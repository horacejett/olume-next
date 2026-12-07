#!/usr/bin/python3 -I
"""账户切换期间暂存有限的请求，只重试尚未接通的 TCP 连接。"""
import asyncio
import contextlib
import os
from pathlib import Path
import sys


HOST = '127.0.0.1'
PORT = 8794
UPSTREAM_PORT = 8787
MAX_CLIENTS = 64
MAX_WAITING_BYTES = 64 * 1024
CONNECT_BUDGET = 12
REQUEST_BUDGET = 75
BUSY_RESPONSE = (b'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n'
                 b'Content-Length: 0\r\nRetry-After: 2\r\nCache-Control: no-store\r\n\r\n')


async def wait_for_upstream(port, paused):
    while True:
        if not paused():
            try:
                upstream = await asyncio.open_connection(HOST, port)
            except OSError:
                pass
            else:
                # 重验暂停状态。此处还没有向旧进程发送任何内容。
                if not paused():
                    return upstream
                await close(upstream[1])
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


class CutoverGate:
    def __init__(self, paused, upstream_port=UPSTREAM_PORT, connect_budget=CONNECT_BUDGET):
        self.paused = paused
        self.upstream_port = upstream_port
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
            wait_for_upstream(self.upstream_port, self.paused), self.connect_budget))
        connected = None
        try:
            first, _ = await asyncio.wait((connecting, reading), return_when=asyncio.FIRST_COMPLETED)
            if reading in first:
                reading.result()  # 请求方已关闭或超出等待容量，不能稍后提交。
                return
            connected, destination = await connecting
            reading.cancel()
            await asyncio.gather(reading, return_exceptions=True)
            if request.at_eof():
                return
            destination.write(buffered)
            await asyncio.wait_for(destination.drain(), REQUEST_BUDGET)
            outgoing = asyncio.create_task(relay(request, destination))
            incoming = asyncio.create_task(relay(connected, client))
            try:
                await asyncio.wait((outgoing, incoming), timeout=REQUEST_BUDGET, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for task in (outgoing, incoming):
                    task.cancel()
                await asyncio.gather(outgoing, incoming, return_exceptions=True)
        except (BufferError, OSError, asyncio.TimeoutError):
            if connected is None:
                await self.reject(client)
        finally:
            for task in (reading, connecting):
                task.cancel()
            results = await asyncio.gather(reading, connecting, return_exceptions=True)
            if isinstance(results[1], tuple):
                await close(results[1][1])
            await close(client)
            self.active -= 1


async def main():
    if sys.platform != 'linux' or not sys.flags.isolated or not os.geteuid() or len(sys.argv) != 1:
        raise SystemExit('BOT_CUTOVER_START_REFUSED')
    pause_marker = Path('/run/olume-bot-cutover/pause')
    gate = CutoverGate(pause_marker.exists)
    server = await asyncio.start_server(gate.handle, HOST, PORT, limit=16384, backlog=64)
    async with server:
        await server.serve_forever()


if __name__ == '__main__':
    asyncio.run(main())
