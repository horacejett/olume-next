export type GhostTrustLevel = 'cindy-official' | 'reviewed' | 'verified-publisher' | 'unverified';

export interface GhostTrustInfo {
  level: GhostTrustLevel;
  publisherSigned: boolean;
  publisherVerified: boolean;
  reviewed: boolean;
  publisherName?: string;
  publisherKeyId?: string;
  reviewerName?: string;
  /** 包含 review 声明但当前客户端不认识该审核 key，不因此抬高等级。 */
  unknownReviewer?: boolean;
}

