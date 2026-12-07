#!/usr/bin/python3 -I
"""账户切换期间暂存有限的请求，只重试尚未接通的 TCP 连接。"""
import asyncio
from array import array
import contextlib
import os
from pathlib import Path
import pwd
import socket
import struct
import sys


HOST = '127.0.0.1'
PORT = 8794
BROKER = '/run/olume-bot-cutover/peer.sock'
MAX_CLIENTS = 64
MAX_WAITING_BYTES = 64 * 1024
CONNECT_BUDGET = 12
REQUEST_BUDGET = 75
BUSY_RESPONSE = (b'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n'
                 b'Content-Length: 0\r\nRetry-After: 2\r\nCache-Control: no-store\r\n\r\n')


async def wait_for_upstream(connect, paused):
    while True:
        if not paused():
            try:
                upstream = await connect()
            except OSError:
                pass
            else:
                # 重验暂停状态。此处还没有向旧进程发送任何内容。
                if not paused():
                    return upstream
                await close(upstream[1])
                if upstream[2] is not None:
                    upstream[2].close()
        await asyncio.sleep(0.05)


async def buffer_waiting_request(source, buffered):
    while chunk := await source.read(8192):
        if len(buffered) + len(chunk) > MAX_WAITING_BYTES:
            raise BufferError
        buffered.extend(chunk)


async def relay(source, destination):
    while chunk := await source.read(16384):
        destination.write(chunk)
        await destination.drain()


async def close(writer):
    writer.close()
    with contextlib.suppress(OSError, asyncio.TimeoutError):
        await asyncio.wait_for(writer.wait_closed(), 0.25)


async def take_descriptor(channel):
    loop = asyncio.get_running_loop()
    reading = loop.create_future()

    def readable():
        if reading.done():
            return
        try:
            result = channel.recvmsg(1, socket.CMSG_SPACE(array('i').itemsize), getattr(socket, 'MSG_CMSG_CLOEXEC', 0))
        except BlockingIOError:
            return
        except OSError as error:
            reading.set_exception(error)
        else:
            reading.set_result(result)

    loop.add_reader(channel.fileno(), readable)
    try:
        return await reading
    except asyncio.CancelledError:
        if reading.done() and not reading.cancelled() and reading.exception() is None:
            for descriptor in received_descriptors(reading.result()[1]):
                os.close(descriptor)
        raise
    finally:
        loop.remove_reader(channel.fileno())


def received_descriptors(ancillary):
    descriptors = array('i')
    for level, kind, contents in ancillary:
        if level == socket.SOL_SOCKET and kind == socket.SCM_RIGHTS:
            descriptors.frombytes(contents[:len(contents) - (len(contents) % descriptors.itemsize)])
    return descriptors


async def broker_connection():
    loop = asyncio.get_running_loop()
    channel = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    channel.setblocking(False)
    descriptors = array('i')
    try:
        await loop.sock_connect(channel, BROKER)
        _, uid, _ = struct.unpack('3i', channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid != 0:
            raise ConnectionRefusedError
        await loop.sock_sendall(channel, b'C')
        response, ancillary, flags, _ = await take_descriptor(channel)
        descriptors = received_descriptors(ancillary)
        if response != b'O' or len(descriptors) != 1 or flags & (socket.MSG_CTRUNC | socket.MSG_TRUNC):
            raise ConnectionRefusedError
        connected = socket.socket(fileno=descriptors.pop())
        try:
            connected.set_inheritable(False)
            reader, writer = await asyncio.open_connection(sock=connected)
        except BaseException:
            connected.close()
            raise
        receipt, channel = channel, None
        return reader, writer, receipt
    finally:
        for descriptor in descriptors:
            os.close(descriptor)
        if channel is not None:
            channel.close()


class CutoverGate:
    def __init__(self, paused, connect, connect_budget=CONNECT_BUDGET):
        self.paused = paused
        self.connect = connect
        self.connect_budget = connect_budget
        self.active = 0

    async def reject(self, client):
        with contextlib.suppress(OSError, asyncio.TimeoutError):
            client.write(BUSY_RESPONSE)
            await asyncio.wait_for(client.drain(), 0.25)

    async def handle(self, request, client):
        if self.active >= MAX_CLIENTS:
            await self.reject(client)
            await close(client)
            return
        self.active += 1
        buffered = bytearray()
        reading = asyncio.create_task(buffer_waiting_request(request, buffered))
        connecting = asyncio.create_task(asyncio.wait_for(
            wait_for_upstream(self.connect, self.paused), self.connect_budget))
        connected = None
        try:
            first, _ = await asyncio.wait((connecting, reading), return_when=asyncio.FIRST_COMPLETED)
            if reading in first:
                reading.result()  # 请求方已关闭或超出等待容量，不能稍后提交。
                return
            connected, destination, receipt = await connecting
            reading.cancel()
            await asyncio.gather(reading, return_exceptions=True)
            if request.at_eof():
                return
            destination.write(buffered)
            await asyncio.wait_for(destination.drain(), REQUEST_BUDGET)
            outgoing = asyncio.create_task(relay(request, destination))
            incoming = asyncio.create_task(relay(connected, client))
            tasks = [outgoing, incoming]
            if receipt is not None:
                # 根代理消失时终止在途连接，防止失去计数后跨过切换门槛。
                tasks.append(asyncio.create_task(asyncio.get_running_loop().sock_recv(receipt, 1)))
            try:
                await asyncio.wait(tasks, timeout=REQUEST_BUDGET, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
        except (BufferError, OSError, asyncio.TimeoutError):
            if connected is None:
                await self.reject(client)
        finally:
            for task in (reading, connecting):
                task.cancel()
            results = await asyncio.gather(reading, connecting, return_exceptions=True)
            if isinstance(results[1], tuple):
                await close(results[1][1])
                if results[1][2] is not None:
                    results[1][2].close()
            await close(client)
            self.active -= 1


async def main():
    if (sys.platform != 'linux' or not sys.flags.isolated or not os.geteuid() or len(sys.argv) != 1 or
            os.geteuid() != pwd.getpwnam('olume-cutover').pw_uid):
        raise SystemExit('BOT_CUTOVER_START_REFUSED')
    pause_marker = Path('/run/olume-bot-cutover/pause')
    gate = CutoverGate(lambda: os.path.lexists(pause_marker), broker_connection)
    server = await asyncio.start_server(gate.handle, HOST, PORT, limit=16384, backlog=64)
    async with server:
        await server.serve_forever()


if __name__ == '__main__':
    asyncio.run(main())
