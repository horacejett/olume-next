import { Monitor } from 'lucide-react';

export function LinkedDeviceIcon({ size = 12, className }: {
  deviceId: string;
  size?: number;
  className?: string;
}) {
  return <Monitor aria-hidden size={size} className={className} />;
}
