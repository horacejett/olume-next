import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export interface ConfirmOptions {
  presentation?: 'standard';
  blocking?: boolean;
  title: string;
  description?: string;
  /** 可选的标题与正文样式；仅调用方显式传入时生效。 */
  textClassName?: string;
  /** 富内容区(渲染在 description 之后;见 ConfirmDialogProps.content)。 */
  content?: ReactNode;
  /** 弹窗最大宽度(px),缺省 400;见 ConfirmDialogProps.maxWidth。 */
  maxWidth?: number;
  confirmText?: string;
  cancelText?: string;
  /** 主按钮变体;destructive 走语义 destructive token(见 ConfirmDialogProps)。 */
  confirmVariant?: 'default' | 'destructive';
  /** 主按钮文字前的小图标(见 ConfirmDialogProps.confirmIcon)。 */
  confirmIcon?: ReactNode;
  /** 让屏幕阅读器开场朗读覆盖 content 清单(见 ConfirmDialogProps.describeContent)。 */
  describeContent?: boolean;
  showCancel?: boolean;
  /**
   * 设了就在弹窗底部加一个"下次不再提示"复选框,并把勾选状态以 '1' 写入
   * `localStorage[dontShowAgainKey]`。下次同 key 调 confirm() 时直接 resolve(true)
   * 跳过弹窗。仅作用于 confirm() (boolean 契约) ; confirmThree() 不受影响。
   * 如需重置,删除对应 localStorage 键即可。
   */
  dontShowAgainKey?: string;
  /** 复选框文案,默认"下次不再提示"。 */
  dontShowAgainLabel?: string;
  /**
   * 让默认焦点落到主按钮(而非 Radix 默认的 Cancel)。
   * 仅适合"主操作非破坏性"的弹窗,例如"前往设置 / 取消"。
   * 破坏性确认(删除/重置等)请保持默认。
   */
  autoFocusConfirm?: boolean;
  /** 逐字输入 expected 才可确认；由 ConfirmDialog 持有本轮输入状态。 */
  requireTypedConfirmation?: {
    expected: string;
    label: ReactNode;
    placeholder?: string;
  };
  /** 允许确认正文与富内容被框选复制。 */
  contentSelectable?: boolean;
}

const DONT_SHOW_AGAIN_PREFIX = 'confirm-dialog.skip:';

function isSkipped(key: string): boolean {
  try {
    return localStorage.getItem(DONT_SHOW_AGAIN_PREFIX + key) === '1';
  } catch {
    return false;
  }
}

function markSkipped(key: string): void {
  try {
    localStorage.setItem(DONT_SHOW_AGAIN_PREFIX + key, '1');
  } catch {
    // localStorage 写失败(隐私模式 / 配额)不致命,下次再问一遍即可。
  }
}

/** 三状态结果:'confirm' = 主按钮 / 'tertiary' = 第三按钮 / 'cancel' = 次按钮、Esc、外部点击。 */
export type ConfirmThreeResult = 'confirm' | 'tertiary' | 'cancel';

export interface ConfirmThreeOptions extends ConfirmOptions {
  /** 第三按钮文案。必填 —— 缺它走不到三状态分支。 */
  tertiaryText: string;
}

/** 带业务复选框的 confirm(如装意识的"立即开启"):返回确认与勾选态。 */
export interface ConfirmWithCheckboxOptions extends Omit<ConfirmOptions, 'dontShowAgainKey' | 'dontShowAgainLabel'> {
  /** 复选框文案。复用 ConfirmDialog 的复选框管线,但不写 localStorage(纯本次语义)。 */
  checkboxLabel: string;
  /** 复选框初始勾选态,缺省 false;每次弹出都复位到该值。 */
  checkboxDefaultChecked?: boolean;
}

interface ConfirmDialogContextValue {
  confirm: (options: ConfirmOptions, signal?: AbortSignal) => Promise<boolean>;
  /** 三状态 confirm — 用于「保存 / 不保存 / 取消」这类需要区分 cancel 与 negative 的场景。 */
  confirmThree: (options: ConfirmThreeOptions, signal?: AbortSignal) => Promise<ConfirmThreeResult>;
  /** 带业务复选框(初始勾选态由 checkboxDefaultChecked 决定,缺省不勾;取消时 checked 恒为 false)。 */
  confirmWithCheckbox: (options: ConfirmWithCheckboxOptions) => Promise<{ ok: boolean; checked: boolean }>;
}

interface QueueItem {
  options: ConfirmOptions & {
    tertiaryText?: string;
    checkboxLabel?: string;
    checkboxDefaultChecked?: boolean;
  };
  resolve: (value: ConfirmThreeResult, dontShowAgain?: boolean) => void;
}

const ConfirmDialogContext = createContext<ConfirmDialogContextValue | null>(null);

/**
 * 一次性清掉之前可能被误勾选的 markdown 保存确认 skip 键。Ctrl+S 之前不弹窗、
 * 直接写盘,有用户在弹窗版本里勾了"下次不再提示"以为只关弹窗,结果连按钮路径
 * 也跳了 —— 这里强制重置一次,让用户重新选择。sentinel 键保证只跑一次。
 * 后续不需要再清的话,这一段连同 sentinel 一起删掉即可。
 */
function clearStaleSkipsOnce(): void {
  const SENTINEL = 'confirm-dialog.cleanup.v1';
  try {
    if (localStorage.getItem(SENTINEL) === '1') return;
    localStorage.removeItem(DONT_SHOW_AGAIN_PREFIX + 'doc.markdown.save-confirm');
    localStorage.setItem(SENTINEL, '1');
  } catch {
    // localStorage 不可用 → 跳过,下次启动再试一次也无害。
  }
}

interface ConfirmSlot {
  currentItem: QueueItem | null;
  open: boolean;
  enqueue: (item: QueueItem) => void;
  abort: (item: QueueItem) => void;
  handleConfirm: (opts?: { dontShowAgain?: boolean }) => void;
  handleTertiary: () => void;
  handleOpenChange: (value: boolean) => void;
  isActive: () => boolean;
  resume: () => void;
}

interface ConfirmSlotHooks {
  isPaused?: () => boolean;
  onIdle?: () => void;
}

function useConfirmSlot(hooks: ConfirmSlotHooks = {}): ConfirmSlot {
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const queueRef = useRef<QueueItem[]>([]);
  const currentItemRef = useRef<QueueItem | null>(null);
  const [currentItem, setCurrentItem] = useState<QueueItem | null>(null);
  const [open, setOpen] = useState(false);
  const isShowingRef = useRef(false);
  const resolvedRef = useRef(false);

  const processNext = useCallback(() => {
    if (hooksRef.current.isPaused?.()) return;
    const next = queueRef.current.shift();
    if (next) {
      currentItemRef.current = next;
      setCurrentItem(next);
      setOpen(true);
      isShowingRef.current = true;
      resolvedRef.current = false;
    }
  }, []);

  const enqueue = useCallback(
    (item: QueueItem) => {
      queueRef.current.push(item);
      if (!isShowingRef.current) {
        processNext();
      }
    },
    [processNext],
  );

  const abort = useCallback((item: QueueItem) => {
    const queuedIndex = queueRef.current.indexOf(item);
    if (queuedIndex >= 0) {
      queueRef.current.splice(queuedIndex, 1);
      item.resolve('cancel');
      return;
    }
    if (currentItemRef.current === item && !resolvedRef.current) {
      resolvedRef.current = true;
      item.resolve('cancel');
      setOpen(false);
    }
  }, []);

  const handleConfirm = useCallback(
    (opts?: { dontShowAgain?: boolean }) => {
      if (!resolvedRef.current) {
        resolvedRef.current = true;
        currentItem?.resolve('confirm', opts?.dontShowAgain);
        setOpen(false);
      }
    },
    [currentItem],
  );

  const handleTertiary = useCallback(() => {
    if (!resolvedRef.current) {
      resolvedRef.current = true;
      currentItem?.resolve('tertiary');
      setOpen(false);
    }
  }, [currentItem]);

  const handleOpenChange = useCallback(
    (value: boolean) => {
      if (!value) {
        if (!resolvedRef.current) {
          resolvedRef.current = true;
          currentItem?.resolve('cancel');
        }
        setOpen(false);
      }
    },
    [currentItem],
  );

  useEffect(() => {
    if (!open && currentItem !== null) {
      const timer = setTimeout(() => {
        isShowingRef.current = false;
        currentItemRef.current = null;
        setCurrentItem(null);
        processNext();
        if (!isShowingRef.current) hooksRef.current.onIdle?.();
      }, 200);
      return () => clearTimeout(timer);
    }
  }, [open, currentItem, processNext]);

  const isActive = useCallback(() => isShowingRef.current || queueRef.current.length > 0, []);
  const resume = useCallback(() => {
    if (!isShowingRef.current) processNext();
  }, [processNext]);

  return {
    currentItem, open, enqueue, abort, handleConfirm, handleTertiary, handleOpenChange,
    isActive, resume,
  };
}

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  // 模块初始化时跑一次性清理,放进 useRef 兜底防止 React StrictMode 双跑(虽然
  // 内部 sentinel 已经够防,这里 ref 只是让闭包语义更清晰)。
  const cleanupOnceRef = useRef(false);
  if (!cleanupOnceRef.current) {
    cleanupOnceRef.current = true;
    clearStaleSkipsOnce();
  }
  const blockingSlotRef = useRef<ConfirmSlot | null>(null);
  const regularSlotRef = useRef<ConfirmSlot | null>(null);
  const regular = useConfirmSlot({ isPaused: () => blockingSlotRef.current?.isActive() ?? false });
  const blocking = useConfirmSlot({ onIdle: () => regularSlotRef.current?.resume() });
  regularSlotRef.current = regular;
  blockingSlotRef.current = blocking;
  const { enqueue: enqueueRegular, abort: abortRegular } = regular;
  const { enqueue: enqueueBlocking, abort: abortBlocking } = blocking;

  const enqueue = useCallback(
    (item: QueueItem) => (item.options.blocking ? enqueueBlocking : enqueueRegular)(item),
    [enqueueBlocking, enqueueRegular],
  );

  const confirm = useCallback(
    (options: ConfirmOptions, signal?: AbortSignal): Promise<boolean> => {
      if (signal?.aborted) return Promise.resolve(false);
      if (options.dontShowAgainKey && isSkipped(options.dontShowAgainKey)) {
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const item: QueueItem = {
          options,
          resolve: (r, dontShowAgain) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', abort);
            if (r === 'confirm' && dontShowAgain && options.dontShowAgainKey) {
              markSkipped(options.dontShowAgainKey);
            }
            resolve(r === 'confirm');
          },
        };
        const abort = () => (options.blocking ? abortBlocking : abortRegular)(item);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) {
          item.resolve('cancel');
          return;
        }
        enqueue(item);
      });
    },
    [abortBlocking, abortRegular, enqueue],
  );

  const confirmThree = useCallback(
    (options: ConfirmThreeOptions, signal?: AbortSignal): Promise<ConfirmThreeResult> => {
      if (signal?.aborted) return Promise.resolve('cancel');
      return new Promise<ConfirmThreeResult>((resolve) => {
        let settled = false;
        const item: QueueItem = {
          options,
          resolve: (r) => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener('abort', abort);
            resolve(r);
          },
        };
        const abort = () => (options.blocking ? abortBlocking : abortRegular)(item);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) {
          item.resolve('cancel');
          return;
        }
        enqueue(item);
      });
    },
    [abortBlocking, abortRegular, enqueue],
  );

  const confirmWithCheckbox = useCallback(
    (options: ConfirmWithCheckboxOptions): Promise<{ ok: boolean; checked: boolean }> => {
      return new Promise((resolve) => {
        enqueue({
          options,
          resolve: (r, checked) => resolve({ ok: r === 'confirm', checked: Boolean(checked) }),
        });
      });
    },
    [enqueue],
  );

  const renderSlot = (slot: ConfirmSlot, zIndex: number) => {
    const { currentItem } = slot;
    if (!currentItem) return null;
    return (
      <ConfirmDialog
        presentation={currentItem.options.presentation}
        open={slot.open}
        onOpenChange={slot.handleOpenChange}
        zIndex={zIndex}
        title={currentItem.options.title}
        description={currentItem.options.description}
        textClassName={currentItem.options.textClassName}
        content={currentItem.options.content}
        maxWidth={currentItem.options.maxWidth}
        confirmText={currentItem.options.confirmText}
        cancelText={currentItem.options.cancelText}
        confirmVariant={currentItem.options.confirmVariant}
        confirmIcon={currentItem.options.confirmIcon}
        describeContent={currentItem.options.describeContent}
        showCancel={currentItem.options.showCancel}
        tertiaryText={currentItem.options.tertiaryText}
        autoFocusConfirm={
          currentItem.options.autoFocusConfirm ??
          (currentItem.options.blocking && currentItem.options.showCancel === false)
        }
        requireTypedConfirmation={currentItem.options.requireTypedConfirmation}
        contentSelectable={currentItem.options.contentSelectable}
        dontShowAgainLabel={
          currentItem.options.dontShowAgainKey
            ? currentItem.options.dontShowAgainLabel ?? '下次不再提示'
            : currentItem.options.checkboxLabel
        }
        checkboxDefaultChecked={currentItem.options.checkboxDefaultChecked}
        onConfirm={slot.handleConfirm}
        onTertiary={slot.handleTertiary}
      />
    );
  };

  return (
    <ConfirmDialogContext.Provider value={{ confirm, confirmThree, confirmWithCheckbox }}>
      {children}
      {renderSlot(regular, 10000)}
      {renderSlot(blocking, 10050)}
    </ConfirmDialogContext.Provider>
  );
}

export function useConfirmDialog(): ConfirmDialogContextValue {
  const context = useContext(ConfirmDialogContext);
  if (!context) {
    throw new Error('useConfirmDialog must be used within ConfirmDialogProvider');
  }
  return context;
}

/**
 * 可选读取全局确认框。仅供既能独立渲染、又能挂在完整应用壳内的复用组件使用：
 * 正式窗口都由 ConfirmDialogProvider 提供共享弹窗；Story / 单测等裸渲染环境返回 null，
 * 避免为了展示一个纯列表就强制复制整套应用 Provider。
 */
export function useOptionalConfirmDialog(): ConfirmDialogContextValue | null {
  return useContext(ConfirmDialogContext);
}
