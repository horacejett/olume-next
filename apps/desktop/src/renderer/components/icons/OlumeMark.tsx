import olumeSymbol from '@/assets/olume-symbol.png';

interface OlumeMarkProps {
  size?: number;
  className?: string;
}

/** 内置模型服务复用正式品牌素材，供应商协议 ID 保持不变。 */
export function OlumeMark({ size = 14, className }: OlumeMarkProps) {
  return <img src={olumeSymbol} width={size} height={size} className={className} alt="" aria-hidden />;
}
