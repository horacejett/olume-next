// Host 的测试命令只匹配 src/*.test.ts，复用上游分层测试与休眠守卫。
import './agent/wave4/providerShareTaskExecutorCore.test.ts';
import './assembly/provider-share-guest-outbound.test.ts';
import './assembly/provider-share-task-executor.test.ts';
