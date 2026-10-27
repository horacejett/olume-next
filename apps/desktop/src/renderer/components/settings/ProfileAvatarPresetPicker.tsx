import * as Popover from '@radix-ui/react-popover';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';
import { presetAvatarPreview } from '@/lib/presetAvatars';
import { cn } from '@/lib/utils';
import { PRESET_AVATAR_IDS, type PresetAvatarId } from '../../../shared/presetAvatarIds';

interface ProfileAvatarPresetPickerProps {
  disabled: boolean;
  selected?: PresetAvatarId;
  onSelect(id: PresetAvatarId): void;
}

/** 个人资料仅选择固定 ID；文件选择、生成与裁剪仍属于原头像上传能力。 */
export function ProfileAvatarPresetPicker({
  disabled,
  selected,
  onSelect,
}: ProfileAvatarPresetPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button variant="secondary" size="sm" compact type="button" disabled={disabled}>
          {t('settings.userProfile.edit.choosePreset')}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={12}
          collisionPadding={16}
          className="z-[10001] w-[360px] max-w-[calc(100vw-32px)] rounded-xl border border-[var(--border-default)] bg-[var(--confirm-bg)] p-3 shadow-lg"
        >
          <div className="grid grid-cols-4 gap-2 min-[400px]:grid-cols-6">
            {PRESET_AVATAR_IDS.map((id, index) => (
              <Tip
                key={id}
                text={t('bots.guided.portrait', { number: index + 1 })}
                contentClassName="z-[10002]"
              >
                <button
                  type="button"
                  aria-label={t('bots.guided.portrait', { number: index + 1 })}
                  aria-pressed={id === selected}
                  disabled={disabled}
                  onClick={() => {
                    onSelect(id);
                    setOpen(false);
                  }}
                  className={cn(
                    'aspect-square overflow-hidden rounded-full outline-none ring-offset-2 ring-offset-[var(--confirm-bg)] hover:ring-1 hover:ring-[var(--border-default)] focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    id === selected && 'ring-2 ring-[var(--focus-ring)]',
                  )}
                >
                  <img
                    src={presetAvatarPreview(id)}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                </button>
              </Tip>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
