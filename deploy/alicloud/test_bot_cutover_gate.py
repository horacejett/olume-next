import asyncio
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location('bot_cutover_gate', Path(__file__).with_name('bot-cutover-gate.py'))
gate_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate_module)

BODY = b'synthetic login test'
POST = (b'POST /api/auth/refresh HTTP/1.1\r\nHost: local\r\nConnection: close\r\nContent-Length: 20\r\n\r\n'
        + BODY)
OK = b'HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'


class GateTest(unittest.IsolatedAsyncioTestCase):
    async def start(self, callback, port=0):
        server = await asyncio.start_server(callback, gate_module.HOST, port)
        self.addAsyncCleanup(server.wait_closed)
        self.addCleanup(server.close)
        return server

    async def provision(self, *, paused=True, budget=0.3, upstream=None):
        self.paused = paused
        self.post = []

        async def origin(reader, writer):
            try:
                header = await reader.readuntil(b'\r\n\r\n')
                body = await reader.readexactly(len(BODY))
                self.post.append(header + body)
                writer.write(OK)
                await writer.drain()
            finally:
                await gate_module.close(writer)

        self.origin = await self.start(upstream or origin)
        port = self.origin.sockets[0].getsockname()[1]
        async def connect():
            reader, writer = await asyncio.open_connection(gate_module.HOST, port)
            return reader, writer, None
        self.gate = gate_module.CutoverGate(lambda: self.paused, connect, budget)
        self.edge = await self.start(self.gate.handle)

    async def submit(self):
        port = self.edge.sockets[0].getsockname()[1]
        reader, writer = await asyncio.open_connection(gate_module.HOST, port)
        writer.write(POST)
        await writer.drain()
        self.addAsyncCleanup(gate_module.close, writer)
        return reader, writer

    async def test_post_waits_without_entering_paused_origin_and_releases_once(self):
        await self.provision()
        reader, _ = await self.submit()
        await asyncio.sleep(0.08)
        self.assertEqual(self.post, [])
        self.paused = False
        self.assertEqual(await asyncio.wait_for(reader.read(), 1), OK)
        self.assertEqual(self.post, [POST])

    async def test_timeout_and_disconnected_waiting_request_never_reach_origin(self):
        await self.provision()
        reader, _ = await self.submit()
        self.assertEqual(await asyncio.wait_for(reader.read(), 1), gate_module.BUSY_RESPONSE)
        _, writer = await self.submit()
        await gate_module.close(writer)
        await asyncio.sleep(0.06)
        self.paused = False
        await asyncio.sleep(0.10)
        self.assertEqual(self.post, [])

    async def test_origin_that_accepted_and_closed_is_not_retried(self):
        accepts = []

        async def origin(reader, writer):
            accepts.append(await reader.readexactly(len(POST)))
            await gate_module.close(writer)

        await self.provision(paused=False, upstream=origin)
        reader, _ = await self.submit()
        self.assertEqual(await asyncio.wait_for(reader.read(), 1), b'')
        self.assertEqual(accepts, [POST])

    async def test_connection_limit_rejects_additional_client(self):
        await self.provision()
        with patch.object(gate_module, 'MAX_CLIENTS', 1):
            reader, _ = await self.submit()
            overloaded, _ = await self.submit()
            self.assertEqual(await asyncio.wait_for(overloaded.read(), 1), gate_module.BUSY_RESPONSE)
            self.paused = False
            self.assertEqual(await asyncio.wait_for(reader.read(), 1), OK)
        self.assertEqual(self.post, [POST])

    async def test_waiting_request_size_limit_rejects_before_contacting_upstream(self):
        await self.provision()
        with patch.object(gate_module, 'MAX_WAITING_BYTES', len(POST) - 1):
            reader, _ = await self.submit()
            self.assertEqual(await asyncio.wait_for(reader.read(), 1), gate_module.BUSY_RESPONSE)
        self.paused = False
        self.assertEqual(self.post, [])
