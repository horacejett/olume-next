"""从固定源码提取 Linux batching 与 shutdown，使用真实 socket 检验退出顺序。

不实现 TURN，不替代完整官方工具互通。macOS 仅为 sendmmsg 提供逐条 sendmsg 适配；
本用例每次 flush 只有一个控制报文，不进入 GSO 分支。原源码保持只读。
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

SOURCE_SHA256 = 'ac4189f3517eafa7c51523b892c889f51d9a323e4246f4dbd1992fd15e4dcfa7'
PATCH = Path(__file__).with_name('coturn-4.18.0-uclient-flush-before-close.patch').resolve()

HEADERS = r'''
#define _GNU_SOURCE
#include <assert.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/udp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <unistd.h>
typedef int evutil_socket_t;
#if !defined(__linux__)
#define SOL_UDP IPPROTO_UDP
#define UDP_SEGMENT 103
struct mmsghdr { struct msghdr msg_hdr; unsigned int msg_len; };
static int sendmmsg(int fd, struct mmsghdr *messages, unsigned int count, int flags) {
  for (unsigned int i = 0; i < count; ++i) {
    ssize_t size = sendmsg(fd, &messages[i].msg_hdr, flags);
    if (size < 0) return i ? (int)i : -1;
    messages[i].msg_len = (unsigned int)size;
  }
  return (int)count;
}
#endif
'''

SESSION_FIXTURE = r'''
static int dropped = 0;
static void send_dropped_inc_helper(void) { ++dropped; }
typedef struct { int state; int ctime; int fd; } app_ur_session;
#define UR_STATE_DONE 2
#define TURN_LOG_LEVEL_INFO 0
#define TURN_LOG_FUNC(...) ((void)0)
static int current_time = 0;
static int clnet_verbose = 0;
/* 替身仅承担原 remove_all_from_ss 的 close 副作用，无 libevent/SSL 依赖。 */
static int remove_all_from_ss(app_ur_session *session) { return close(session->fd); }
'''

MAIN = r'''
static void udp_pair(int *client, int *receiver) {
  *receiver = socket(AF_INET, SOCK_DGRAM, 0);
  *client = socket(AF_INET, SOCK_DGRAM, 0);
  assert(*receiver >= 0 && *client >= 0);
  struct sockaddr_in address = {0};
  address.sin_family = AF_INET;
  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  assert(bind(*receiver, (struct sockaddr *)&address, sizeof(address)) == 0);
  socklen_t length = sizeof(address);
  assert(getsockname(*receiver, (struct sockaddr *)&address, &length) == 0);
  assert(connect(*client, (struct sockaddr *)&address, length) == 0);
}
int main(void) {
  app_ur_session sessions[2] = {{0}, {0}};
  int receivers[2];
  char payload[] = "SYNTHETIC_REFRESH_ZERO";
  char buffer[64];
  for (int i = 0; i < 2; ++i) udp_pair(&sessions[i].fd, &receivers[i]);
  /* 对应 timer_handler: begin -> Refresh(0) 入队 -> shutdown -> end。 */
  uclient_send_batch_begin();
  for (int i = 0; i < 2; ++i) {
    assert(uclient_tx_enqueue(sessions[i].fd, payload, sizeof(payload)));
    client_shutdown(&sessions[i]);
  }
  uclient_send_batch_end();
  int received = 0;
  for (int i = 0; i < 2; ++i) {
    if (recv(receivers[i], buffer, sizeof(buffer), MSG_DONTWAIT) > 0) ++received;
    close(receivers[i]);
  }
  printf("{\"controlSendDropped\":%d,\"controlReceived\":%d,", dropped, received);
  /* 真正向坏 fd 发送仍计为 dropped；补丁不能绕过错误计数。 */
  int invalid, receiver;
  udp_pair(&invalid, &receiver);
  close(invalid);
  int before = dropped;
  uclient_send_batch_begin();
  assert(uclient_tx_enqueue(invalid, payload, sizeof(payload)));
  uclient_send_batch_end();
  printf("\"actualSendFailureDropped\":%d}\n", dropped - before);
  close(receiver);
  return 0;
}
'''


def compile_case(source: str, directory: Path, name: str, compiler: str) -> dict[str, int]:
    # batching 主体逐字提取；强制选择 shutdown 的 Linux 分支以便 macOS 运行同一顺序。
    batching = source.split('#define UCLIENT_TX_BATCH 64\n', 1)[1].split('#else  /* !__linux__ */', 1)[0]
    shutdown = source.split('static int client_shutdown(app_ur_session *elem) {', 1)[1].split('\n}\n', 1)[0]
    shutdown = shutdown.replace('#if defined(__linux__)', '#if 1')
    content = (HEADERS + '#define UCLIENT_TX_BATCH 64\n' + batching + SESSION_FIXTURE
               + 'static int client_shutdown(app_ur_session *elem) {' + shutdown + '\n}\n' + MAIN)
    filename = directory / (name + '.c')
    executable = directory / name
    filename.write_text(content)
    subprocess.run([compiler, '-std=c11', '-Wall', '-Wextra', '-Werror', str(filename), '-o', str(executable)],
                   check=True, timeout=30)
    result = subprocess.run([str(executable)], capture_output=True, text=True, check=True, timeout=5)
    return json.loads(result.stdout)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', required=True)
    parser.add_argument('--cc', required=True)
    args = parser.parse_args()
    source = Path(args.source_dir) / 'src/apps/uclient/uclient.c'
    raw = source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SOURCE_SHA256:
        raise ValueError('固定 v4.18.0 uclient.c SHA-256 不匹配')
    if not Path(args.cc).is_absolute():
        raise ValueError('编译器必须使用明确的绝对路径')
    with tempfile.TemporaryDirectory(prefix='coturn-shutdown-source-') as temporary:
        root = Path(temporary)
        copied = root / 'src/apps/uclient/uclient.c'
        copied.parent.mkdir(parents=True)
        copied.write_bytes(raw)
        subprocess.run(['git', 'apply', '--check', str(PATCH)], cwd=root, check=True, timeout=5)
        subprocess.run(['git', 'apply', str(PATCH)], cwd=root, check=True, timeout=5)
        before = compile_case(raw.decode(), root, 'before', args.cc)
        after = compile_case(copied.read_text(), root, 'after', args.cc)
        assert before == {'controlSendDropped': 2, 'controlReceived': 0, 'actualSendFailureDropped': 1}, before
        assert after == {'controlSendDropped': 0, 'controlReceived': 2, 'actualSendFailureDropped': 1}, after
        print(json.dumps({'status': 'ok', 'scope': 'extracted-source-shutdown-only', 'before': before, 'after': after}))


if __name__ == '__main__':
    main()
