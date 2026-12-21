// OLUME 修改自 makecindy/cindy v0.1.198（Apache-2.0），保留同账号任务复制所需的接口。
export type ProfileReleaseFailure = { code: 'PRECONDITION_FAILED'; reason: 'HOST_PROFILE_RELEASE_FAILED'; message: string };
type OwnerWriteDrain = {
  code: 'PRECONDITION_FAILED'; reason: 'HOST_OWNER_WRITE_DRAINING'; message: string;
};
export type ProfileHold = string | ProfileReleaseFailure | OwnerWriteDrain;
