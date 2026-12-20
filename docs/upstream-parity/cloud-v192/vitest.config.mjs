export default {
  test: {
    cache: false,
    environment: "node",
    maxWorkers: 1,
    testTimeout: 8000,
    include: ["live/source.test.ts", "live/dedup.test.ts", "loopback.test.ts", "rooms.test.ts"],
  },
};
