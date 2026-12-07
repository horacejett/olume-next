#!/bin/sh
# 深圳 TURN 4.18.0 / 4.19.2 固定发布。两个版本均由原服务单元运行。
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 077

service=olume-turnserver.service
base=/opt/olume-turnserver
old=$base/releases/4.18.0-23c6c1d32
new=$base/releases/4.19.2-32d62f3b
archive=/home/olume-admin/turn-4192-32d62f3b-stage/olume-turnserver-4.19.2-32d62f3b-noble-amd64.tar.gz
archive_sha=5bf86974137564dad75f1ae1b80b9e853f885abd42d75a333ff8111de6fd4aef
binary_sha=3daac5e8e2ea0a2a56cc7f02722ebea07486d6d2d40de6705019bc2881951d67
drain_state=/run/olume-turn-4192-draining
staging=
restore=

fail() { printf '%s\n' "$1" >&2; exit 1; }

cleanup() {
    result=$?
    trap - EXIT
    if [ -n "$restore" ]; then
        if point_to "$restore" && timeout 18s systemctl restart "$service" && wait_ready "$restore"; then
            printf '%s\n' 'TURN_PREVIOUS_RELEASE_RESTORED' >&2
        else
            printf '%s\n' 'TURN_RESTORE_FAILED' >&2
        fi
        result=1
    fi
    if [ -n "$staging" ]; then rm -rf -- "$staging"; fi
    exit "$result"
}

point_to() {
    linkdir=$(mktemp -d "$base/.turn-link.XXXXXXXX") || return 1
    if ln -s "$1" "$linkdir/current" && mv -T "$linkdir/current" "$base/current"; then
        rmdir "$linkdir"
    else
        rm -f "$linkdir/current"
        rmdir "$linkdir"
        return 1
    fi
}

main_pid() { systemctl show --property MainPID --value "$service"; }

socket_count() {
    transport=$1
    target_pid=$2
    sockets=$(ss -H "-a${transport}np") || return 1
    printf '%s\n' "$sockets" | awk -v pid="$target_pid" -v transport="$transport" '
        index($0, "pid=" pid ",") {
            n = split($4, addr, ":")
            port = addr[n] + 0
            if (transport == "u" && port >= 49160 && port <= 49259) count++
            if (transport == "t" && $1 != "LISTEN" && (port == 3478 || port == 5349)) count++
        }
        END { print count + 0 }
    '
}

require_idle() {
    test "$(main_pid)" = "$1" || fail TURN_PROCESS_CHANGED
    relays=$(socket_count u "$1") && controls=$(socket_count t "$1") || fail TURN_SOCKET_PROBE_FAILED
    test "$relays" = 0 || fail TURN_RELAY_IN_USE
    test "$controls" = 0 || fail TURN_CONTROL_IN_USE
}

drain_exited_cleanly() {
    receipt=$(systemctl show "$service" -p ActiveState -p SubState -p Result \
        -p ExecMainPID -p ExecMainCode -p ExecMainStatus) || return 1
    printf '%s\n' "$receipt" | awk -v pid="$1" '
        $0 == "ActiveState=inactive" { inactive=1 }
        $0 == "SubState=dead" { dead=1 }
        $0 == "Result=success" { success=1 }
        $0 == "ExecMainPID=" pid { original=1 }
        $0 == "ExecMainCode=1" { exited=1 }
        $0 == "ExecMainStatus=0" { clean=1 }
        END { exit !(inactive && dead && success && original && exited && clean) }
    '
}

drain_worker() {
    source_path=$1
    target_path=$2
    awk '
        /^[[:space:]]*#/ {next}
        { row=$0; sub(/^[[:space:]]+/, "", row); split(row, p, /[[:space:]=]+/) }
        p[1] == "drain-min-allocations" && p[2] != "0" { exit 1 }
    ' /etc/olume-turnserver/turnserver.conf || fail TURN_DRAIN_THRESHOLD_UNSAFE

    pid=$(main_pid)
    if [ "$pid" -gt 1 ]; then
        test "$(readlink "/proc/$pid/exe")" = "$source_path/bin/turnserver" || fail TURN_PROCESS_CHANGED
    fi
    if [ -f "$drain_state" ]; then
        read -r saved_source saved_target old_pid < "$drain_state"
        test "$saved_source" = "$source_path" && test "$saved_target" = "$target_path" || fail TURN_OTHER_DRAIN_PENDING
        test "$pid" = "$old_pid" || test "$pid" = 0 || fail TURN_PROCESS_CHANGED
    else
        test "$pid" -gt 1 || fail TURN_PROCESS_INACTIVE
        require_idle "$pid"
        old_pid=$pid
        printf '%s %s %s\n' "$source_path" "$target_path" "$old_pid" > "$drain_state"
    fi

    drain_started=$(date +%s%N)
    if [ "$pid" -gt 1 ]; then
        systemctl kill --kill-whom=main --signal=SIGUSR1 "$service" || fail TURN_DRAIN_SIGNAL_FAILED
    fi
    for _round in $(seq 1 100); do
        pid=$(main_pid)
        if [ "$pid" = 0 ]; then
            restore=$source_path
            rm "$drain_state"
            # 正常退出由原 PID 的 systemd 回执确认，运行日志可能只保留警告等级。
            drain_exited_cleanly "$old_pid" || fail TURN_DRAIN_UNCONFIRMED
            drain_finished=$(date +%s%N)
            printf 'TURN_DRAIN_MS=%s\n' "$(((drain_finished - drain_started) / 1000000))"
            return 0
        fi
        test "$pid" = "$old_pid" || fail TURN_PROCESS_CHANGED
        sleep 0.2
    done
    fail TURN_DRAIN_PENDING
}

wait_ready() {
    for _round in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
        pid=$(main_pid)
        if test "$pid" -gt 1 && test "$(readlink "/proc/$pid/exe" || :)" = "$1/bin/turnserver"; then
            listeners=$(ss -H -atnp) || return 1
            if printf '%s\n' "$listeners" | awk -v pid="$pid" '
                $1 == "LISTEN" && index($0, "pid=" pid ",") {
                    n = split($4, addr, ":"); port = addr[n] + 0
                    if (port == 3478) turn = 1
                    if (port == 5349) turns = 1
                }
                END { exit !(turn && turns) }
            '; then
                udp=$(ss -H -aunp) || return 1
                if printf '%s\n' "$udp" | awk -v pid="$pid" '
                    index($0, "pid=" pid ",") { n = split($4, addr, ":"); if (addr[n] + 0 == 3478) ready = 1 }
                    END { exit !ready }
                '; then return 0; fi
            fi
        fi
        sleep 0.1
    done
    return 1
}

prepare_release() {
    test ! -e "$new" && test ! -L "$new" || fail TURN_RELEASE_EXISTS
    staging=$(mktemp -d "$base/releases/.turn4192.XXXXXXXX")
    install -m 0600 "$archive" "$staging/archive"
    printf '%s  %s\n' "$archive_sha" "$staging/archive" | sha256sum -c -
    mkdir -m 0755 "$staging/release"
    tar --no-same-owner --no-same-permissions --no-xattrs --warning=no-unknown-keyword \
        -xzf "$staging/archive" -C "$staging/release"
    rm "$staging/archive"
    printf '%s  %s\n' "$binary_sha" "$staging/release/bin/turnserver" | sha256sum -c -
    chmod 0755 "$staging/release/bin" "$staging/release/bin/turnserver"
    chmod 0644 "$staging/release/SHA256SUMS" "$staging/release/coturn-LICENSE.txt"
    mv -T "$staging/release" "$new"
    printf '%s\n' TURN_RELEASE_PREPARED
}

rotate() {
    source=$1
    destination=$2
    test "$(readlink -f "$base/current")" = "$source" || fail TURN_POINTER_CHANGED
    test "$(stat -c '%u:%g:%a' "$destination/bin/turnserver")" = 0:0:755 || fail TURN_BINARY_MODE
    printf '%s  %s\n' "$binary_sha" "$new/bin/turnserver" | sha256sum -c -
    test "$(id -u olume-turn)" -gt 0 || fail TURN_USER_INVALID
    drain_worker "$source" "$destination"
    point_to "$destination"
    timeout 3s systemctl start "$service"
    wait_ready "$destination" || fail TURN_NEW_LISTENERS_UNCONFIRMED
    restore=
    printf '%s\n' TURN_ROTATION_READY
}

test "$(id -u)" = 0 || fail TURN_ADMIN_REQUIRED
test "$#" = 1 || fail TURN_ONE_ACTION_REQUIRED
exec 9>/run/lock/olume-turn-4192-release.lock
flock -n 9 || fail TURN_OPERATION_IN_PROGRESS
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

case "$1" in
    prepare) prepare_release ;;
    upgrade) rotate "$old" "$new" ;;
    rollback) rotate "$new" "$old" ;;
    *) fail TURN_ACTION_INVALID ;;
esac
