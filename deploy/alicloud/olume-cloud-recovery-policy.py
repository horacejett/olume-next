#!/usr/bin/python3 -I
"""通过本机匿名探针识别账户宿主故障，并把恢复交给固定管理入口。"""

import contextlib
import fcntl
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time


INSTALL = Path('/usr/local/libexec/olume-cloud-recovery')
CONFIG = Path('/etc/olume-cloud-recovery')
RUNTIME = Path('/run/olume-cloud-recovery')
ADMIN_LOCK = Path('/run/olume-admin.lock')
CGROUP = Path('/sys/fs/cgroup/system.slice/olume-cloud.service')
SECOND = 1_000_000_000
HEALTH_DEADLINE = 2
START_GRACE = 90 * SECOND
UNHEALTHY_LIMIT = 120 * SECOND
MIN_SAMPLE_GAP = 20 * SECOND
MAX_SAMPLE_GAP = 75 * SECOND
RECOVERY_COOLDOWN = 120 * SECOND
RECOVERY_WINDOW = 1800 * SECOND
RECOVERY_BUDGET = 2
FAILURE_RESULTS = {'core-dump', 'exit-code', 'oom-kill', 'signal', 'timeout', 'watchdog'}
HEALTH_ROUTES = ('/healthz', '/api/auth/providers')
INVOCATION = re.compile('[0-9a-f]{32}', re.ASCII)
NS_NUMBER = re.compile('[0-9]{1,18}', re.ASCII)


class PolicyError(RuntimeError):
    pass


class Busy(PolicyError):
    pass


def require(condition, code):
    if not condition:
        raise PolicyError(code)


def trusted_directory(directory, private=False):
    for parent in (*reversed(directory.parents), directory):
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022,
                'POLICY_DIRECTORY_UNTRUSTED')
    if private:
        require(not info.st_mode & 0o077, 'POLICY_DIRECTORY_UNTRUSTED')


def private_file(info):
    return stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and not info.st_mode & 0o077


@contextlib.contextmanager
def exclusive_lock(path):
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, 0o600)
    try:
        require(private_file(os.fstat(fd)), 'POLICY_LOCK_UNTRUSTED')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Busy('POLICY_LOCK_BUSY') from None
        yield
    finally:
        os.close(fd)


def read_private(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        require(private_file(info) and info.st_size <= limit, 'POLICY_FILE_UNTRUSTED')
        value = stream.read(limit + 1)
        after = os.fstat(stream.fileno())
        require(len(value) == info.st_size and (info.st_mtime_ns, info.st_ctime_ns) ==
                (after.st_mtime_ns, after.st_ctime_ns), 'POLICY_FILE_CHANGED')
        return value


def armed_mode():
    trusted_directory(CONFIG)
    try:
        marker = read_private(CONFIG / 'armed', 16)
    except FileNotFoundError:
        return False
    require(marker == b'armed-v1\n', 'POLICY_ARMING_INVALID')
    return True


def maintenance_active():
    return os.path.lexists(RUNTIME / 'maintenance')


def blank_state(now, armed):
    return {'schema': 1, 'armed': armed, 'sample_ns': now, 'invocation_id': None,
            'misses': 0, 'unhealthy_since_ns': None, 'last_miss_ns': None, 'attempts': []}


def validate_state(state, now):
    require(isinstance(state, dict) and set(state) == set(blank_state(now, False)) and
            type(state['schema']) is int and state['schema'] == 1 and type(state['armed']) is bool,
            'POLICY_STATE_INVALID')
    stamp, first, last = (state[key] for key in ('sample_ns', 'unhealthy_since_ns', 'last_miss_ns'))
    require(type(stamp) is int and 0 < stamp <= now, 'POLICY_STATE_CLOCK_INVALID')
    ident, misses, attempts = (state[key] for key in ('invocation_id', 'misses', 'attempts'))
    require(ident is None or isinstance(ident, str) and INVOCATION.fullmatch(ident), 'POLICY_STATE_INVALID')
    require(type(misses) is int and 0 <= misses <= 1000, 'POLICY_STATE_INVALID')
    require((misses == 0 and first is None and last is None) or
            (misses > 0 and ident is not None and type(first) is int and type(last) is int and 0 < first <= last <= stamp),
            'POLICY_STATE_INVALID')
    require(isinstance(attempts, list) and len(attempts) <= RECOVERY_BUDGET and
            all(type(value) is int and 0 < value <= stamp for value in attempts) and
            attempts == sorted(set(attempts)), 'POLICY_STATE_INVALID')


def read_state(now, armed):
    try:
        state = json.loads(read_private(RUNTIME / 'observation.json', 4096))
    except FileNotFoundError:
        return blank_state(now, armed)
    except (UnicodeError, ValueError):
        raise PolicyError('POLICY_STATE_INVALID') from None
    validate_state(state, now)
    return state


def write_state(state):
    target = RUNTIME / 'observation.json'
    temporary = RUNTIME / ('.observation-' + secrets.token_hex(8))
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='ascii') as stream:
            json.dump(state, stream, separators=(',', ':'))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
        directory = os.open(RUNTIME, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        temporary.unlink(missing_ok=True)


def sample_memory():
    try:
        current = int((CGROUP / 'memory.current').read_text('ascii').strip())
        maximum = int((CGROUP / 'memory.max').read_text('ascii').strip())
        if current < 0 or maximum <= 0:
            raise ValueError
    except (OSError, ValueError, UnicodeError):
        return {'memory_pressure': 'unavailable'}
    percent = current * 100 // maximum
    pressure = 'critical' if percent >= 85 else 'elevated' if percent >= 70 else 'normal'
    return {'memory_pressure': pressure, 'memory_percent': min(percent, 999)}


def probe(route):
    require(route in HEALTH_ROUTES, 'POLICY_PROBE_UNAPPROVED')
    connection = http.client.HTTPConnection('127.0.0.1', 8787, timeout=HEALTH_DEADLINE)
    try:
        connection.request('GET', route, headers={'Connection': 'close', 'Accept': 'application/json'})
        with connection.getresponse() as response:
            return response.status == 200
    except (OSError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def numeric(value):
    if isinstance(value, str) and NS_NUMBER.fullmatch(value):
        return int(value)
    return 0


def unit_identity(unit, now):
    if (unit.get('LoadState') != 'loaded' or unit.get('Job') not in ('', '0') or
            unit.get('ControlPID') != '0' or unit.get('NeedDaemonReload') != 'no'):
        return None
    ident = unit.get('InvocationID', '')
    if not isinstance(ident, str) or not INVOCATION.fullmatch(ident) or ident == '0' * 32:
        return None
    if (unit.get('ActiveState') == 'failed' and unit.get('SubState') == 'failed' and
            unit.get('Result') in FAILURE_RESULTS and unit.get('MainPID') == '0'):
        pid = numeric(unit.get('ExecMainPID'))
        if 1 < pid < 2**31:
            return ('failed', ident, pid, 0)
    if (unit.get('ActiveState') == 'active' and unit.get('SubState') == 'running' and
            unit.get('Result') == 'success'):
        pid = numeric(unit.get('MainPID'))
        entered = numeric(unit.get('ActiveEnterTimestampMonotonic')) * 1000
        if 1 < pid < 2**31 and 0 < entered <= now:
            return ('active', ident, pid, entered)
    return None


def reset_health(state):
    state.update(misses=0, unhealthy_since_ns=None, last_miss_ns=None)


def assess(state, unit, now, armed, inspect, check):
    """评估时无需权限改动。只有确认后的候选才提交给持锁恢复器。"""
    if state['armed'] != armed or now - state['sample_ns'] > MAX_SAMPLE_GAP:
        reset_health(state)
    state.update(armed=armed, sample_ns=now)
    state['attempts'] = [value for value in state['attempts'] if now - value < RECOVERY_WINDOW]
    identity = unit_identity(unit, now)
    if identity is None:
        reset_health(state)
        state['invocation_id'] = None
        return 'POLICY_UNIT_INELIGIBLE', None
    life, ident, pid, entered = identity
    if state['invocation_id'] != ident:
        reset_health(state)
        state['invocation_id'] = ident
    if life == 'failed':
        reset_health(state)
        return 'POLICY_CRASH_CONFIRMED', {'mode': 'failed', 'invocation_id': ident, 'pid': pid}
    if now - entered < START_GRACE:
        reset_health(state)
        return 'POLICY_START_GRACE', None
    health = tuple(check(route) for route in HEALTH_ROUTES)
    if unit_identity(inspect(), now) != identity:
        reset_health(state)
        return 'POLICY_UNIT_CHANGED', None
    if any(health):
        reset_health(state)
        return ('POLICY_HEALTHY' if all(health) else 'POLICY_PARTIAL_HEALTH'), None
    last = state['last_miss_ns']
    if last is None:
        state.update(misses=1, unhealthy_since_ns=now, last_miss_ns=now)
    elif now - last >= MIN_SAMPLE_GAP:
        state.update(misses=min(state['misses'] + 1, 1000), last_miss_ns=now)
    if state['misses'] < 3 or now - state['unhealthy_since_ns'] < UNHEALTHY_LIMIT:
        return 'POLICY_RECOVERY_PENDING', None
    if any(tuple(check(route) for route in HEALTH_ROUTES)):
        reset_health(state)
        return 'POLICY_RECOVERED_ON_RECHECK', None
    if unit_identity(inspect(), now) != identity:
        reset_health(state)
        return 'POLICY_UNIT_CHANGED', None
    return 'POLICY_HANG_CONFIRMED', {'mode': 'hung', 'invocation_id': ident, 'pid': pid,
                                     'unhealthy_since_ns': state['unhealthy_since_ns']}


def reserve_attempt(state, now):
    attempts = state['attempts']
    if len(attempts) >= RECOVERY_BUDGET:
        return 'POLICY_RECOVERY_BUDGET_EXHAUSTED'
    if attempts and now - attempts[-1] < RECOVERY_COOLDOWN:
        return 'POLICY_RECOVERY_COOLDOWN'
    attempts.append(now)
    return None


def run_cycle(runner):
    with exclusive_lock(RUNTIME / 'policy.lock'):
        armed = armed_mode()
        observation = {'status': 'observed', 'mode': 'armed' if armed else 'observe'}
        now = time.monotonic_ns()
        state = read_state(now, armed)
        try:
            with exclusive_lock(ADMIN_LOCK):
                if maintenance_active():
                    reset_health(state)
                    state.update(armed=armed, sample_ns=now)
                    write_state(state)
                    (RUNTIME / 'interrupted.json').unlink(missing_ok=True)
                    return {**observation, 'code': 'POLICY_MAINTENANCE'}
                unit = runner.inspect_unit()
                code, request = assess(state, unit, now, armed, runner.inspect_unit, probe)
                if armed and code == 'POLICY_UNIT_INELIGIBLE':
                    request = runner.interrupted_recovery(unit, now)
                    if request is not None:
                        code = 'POLICY_RESUME_CONFIRMED'
                observation.update(code=code, **sample_memory())
                if armed and request:
                    limit = reserve_attempt(state, now)
                    if limit:
                        observation['code'] = limit
                        request = None
                write_state(state)
        except Busy:
            reset_health(state)
            state.update(armed=armed, sample_ns=now)
            write_state(state)
            return {**observation, 'status': 'skipped', 'code': 'POLICY_LOCK_BUSY'}
        if armed and request:
            # 恢复器重新取得同一个管理锁、重验 unit 与探针，管理动作之间允许插入停机。
            if not armed_mode() or maintenance_active():
                return {**observation, 'code': 'POLICY_DISARMED_BEFORE_RECOVERY'}
            try:
                result = runner.recover(request)
            except Exception:
                return {**observation, 'status': 'failed', 'code': 'POLICY_RUNNER_FAILED'}
            if not isinstance(result, dict) or not re.fullmatch('[A-Z0-9_]{1,80}', str(result.get('code'))):
                return {**observation, 'status': 'failed', 'code': 'POLICY_RUNNER_INVALID'}
            status, archived = result.get('status'), result.get('archived')
            if status not in ('recovered', 'skipped', 'failed') or type(archived) is not int or not 0 <= archived <= 7:
                return {**observation, 'status': 'failed', 'code': 'POLICY_RUNNER_INVALID'}
            return {**observation, 'status': status, 'code': result['code'], 'archived': archived}
        return observation


def main():
    require(sys.platform == 'linux' and sys.flags.isolated and os.getuid() == os.geteuid() == 0
            and not sys.argv[1:] and Path(__file__).resolve() == INSTALL / 'olume_cloud_recovery_policy.py',
            'POLICY_INVOCATION_DISALLOWED')
    trusted_directory(INSTALL)
    trusted_directory(RUNTIME, private=True)
    trusted_directory(ADMIN_LOCK.parent)
    for file in (Path(__file__), INSTALL / 'olume_cloud_recover.py'):
        info = file.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and not info.st_mode & 0o022,
                'POLICY_CODE_UNTRUSTED')
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(INSTALL))
    import olume_cloud_recover as runner
    try:
        return run_cycle(runner)
    except Busy:
        return {'status': 'skipped', 'code': 'POLICY_LOCK_BUSY'}


if __name__ == '__main__':
    try:
        report = main()
    except PolicyError as error:
        report = {'status': 'failed', 'code': str(error)}
    except Exception:
        report = {'status': 'failed', 'code': 'POLICY_RUNTIME_FAILED'}
    print(json.dumps(report, ensure_ascii=True, separators=(',', ':')), flush=True)
    sys.exit(1 if report['status'] == 'failed' else 0)
