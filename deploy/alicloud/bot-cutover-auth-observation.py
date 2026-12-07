#!/usr/bin/python3 -I
"""生成仅记录登录类别的 Nginx 观察配置，并汇总旧登录的近期完成情况。"""

import argparse
import json
import os
from pathlib import Path
import re
import stat
import time


WINDOW_MS = 306_000
LOG_LIMIT = 4 * 1024 * 1024
LOG_PATH = '/var/log/nginx/olume-cloud-cutover-auth.log'
FORMAT_ANCHOR = b"log_format olume_cloud '$request_method $status $request_time';\n"
SITE_ANCHOR = b'    access_log /var/log/nginx/olume-cloud-access.log olume_cloud;\n'
METADATA = b'''map "$request_method:$uri" $olume_cutover_auth_kind {
    default "";
    "GET:/api/auth/account/authorize" browser_begin;
    "POST:/api/auth/account/submit" browser_submit;
    "POST:/api/auth/account/native/authorize" native_issue;
    "POST:/api/auth/token" token;
    "POST:/api/auth/refresh" refresh;
}
map $olume_cutover_auth_kind $olume_cutover_auth_log {
    "" 0;
    default 1;
}
log_format olume_cutover_auth '$msec $olume_cutover_auth_kind $status $request_time';
'''
RECORD = re.compile(rb'(\d{10})\.(\d{3}) (browser_begin|browser_submit|native_issue|token|refresh) ([1-5]\d\d) \d+\.\d{3}')
ISSUER_KINDS = (b'browser_begin', b'browser_submit', b'native_issue')


def render(original):
    if (original.count(FORMAT_ANCHOR) != 1 or original.count(SITE_ANCHOR) != 1 or
            b'olume_cutover_auth' in original or LOG_PATH.encode() in original):
        raise ValueError('NGINX_OBSERVATION_BASELINE_CHANGED')
    access = f'    access_log {LOG_PATH} olume_cutover_auth if=$olume_cutover_auth_log;\n'.encode()
    return original.replace(FORMAT_ANCHOR, FORMAT_ANCHOR + METADATA).replace(SITE_ANCHOR, SITE_ANCHOR + access)


def summarize(path, started_ms, observed_inode, now_ms):
    if not 0 < started_ms <= now_ms:
        raise ValueError('OBSERVATION_CLOCK_INVALID')
    since = now_ms - WINDOW_MS
    counts = {kind.decode(): 0 for kind in (*ISSUER_KINDS, b'token', b'refresh')}
    successful_issuances = 0
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    with os.fdopen(os.open(path, flags), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_ino != observed_inode:
            raise ValueError('OBSERVATION_LOG_INVALID')
        offset = max(0, info.st_size - LOG_LIMIT)
        stream.seek(offset)
        content = stream.read(min(LOG_LIMIT, info.st_size))
        current = path.lstat()
        if (len(content) != info.st_size - offset or current.st_ino != info.st_ino or
                current.st_dev != info.st_dev or current.st_size < info.st_size):
            raise ValueError('OBSERVATION_LOG_CHANGED')
    lines = content.splitlines()
    if content and not content.endswith(b'\n'):
        # 日志尚在写入或被截断时，倒计时不能据此放行。
        raise ValueError('OBSERVATION_RECORD_INCOMPLETE')
    complete_window = started_ms <= since and offset == 0
    for line in lines[1:] if offset else lines:
        entry = RECORD.fullmatch(line)
        if not entry:
            raise ValueError('OBSERVATION_RECORD_INVALID')
        timestamp = int(entry[1]) * 1000 + int(entry[2])
        if timestamp > now_ms + 2000:
            raise ValueError('OBSERVATION_CLOCK_INVALID')
        if offset and started_ms <= timestamp <= since:
            complete_window = True
        if timestamp < max(since, started_ms):
            continue
        kind, status = entry[3], int(entry[4])
        counts[kind.decode()] += 1
        if kind in ISSUER_KINDS and 200 <= status < 400:
            successful_issuances += 1
    return {'schemaVersion': 1, 'windowSeconds': WINDOW_MS // 1000, 'completeWindow': complete_window,
            'recentCompletedRequests': counts, 'recentSuccessfulIssuances': successful_issuances,
            'noCompletedIssuanceInWindow': complete_window and not any(counts[kind.decode()] for kind in ISSUER_KINDS)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='operation', required=True)
    prepare = commands.add_parser('render')
    prepare.add_argument('original', type=Path)
    prepare.add_argument('output', type=Path)
    report = commands.add_parser('summarize')
    report.add_argument('log', type=Path)
    report.add_argument('started_ms', type=int)
    report.add_argument('observed_inode', type=int)
    args = parser.parse_args()
    if args.operation == 'render':
        candidate = render(args.original.read_bytes())
        with args.output.open('xb') as destination:
            destination.write(candidate)
    else:
        print(json.dumps(summarize(args.log, args.started_ms, args.observed_inode, time.time_ns() // 1_000_000)))
