/**
 * 图标适配层 —— 统一改用 IconPark（@icon-park/react），对外保持与原 lucide-react 一致的导入名与用法。
 *
 * 设计：
 * - 颜色：outline 主题、不传 fill 时默认 currentColor，跟随文字色（`text-*` className 生效）。
 * - 尺寸：兼容 className（如 `size-4` / `h-4 w-4`）与数字 `size` 属性两种写法；
 *   IconPark 的 svg 设为 100% 填充外层 span，由 span 尺寸决定大小（见 globals.css 的 .i-icon 规则）。
 * - 线宽/圆角：沿用 IconPark 默认（strokeWidth 4 / round），保证全局风格一致。
 *
 * 本文件由脚本根据 lucide→IconPark 映射生成；新增图标时更新映射后重新生成。
 */
import * as React from 'react'
import {
  AddPic as IpAddPic,
  AlarmClock as IpAlarmClock,
  ArrowDown as IpArrowDown,
  ArrowLeft as IpArrowLeft,
  ArrowRight as IpArrowRight,
  ArrowUp as IpArrowUp,
  Attention as IpAttention,
  BachelorCap as IpBachelorCap,
  BookOpen as IpBookOpen,
  Brain as IpBrain,
  Branch as IpBranch,
  Fork as IpFork,
  Calendar as IpCalendar,
  CalendarDot as IpCalendarDot,
  Camera as IpCamera,
  Caution as IpCaution,
  Check as IpCheck,
  CheckOne as IpCheckOne,
  Checkbox as IpCheckbox,
  Checklist as IpChecklist,
  Clipboard as IpClipboard,
  Close as IpClose,
  CloseOne as IpCloseOne,
  Code as IpCode,
  ColorCard as IpColorCard,
  Column as IpColumn,
  Comments as IpComments,
  Compass as IpCompass,
  Components as IpComponents,
  Copy as IpCopy,
  CornerDownLeft as IpCornerDownLeft,
  Cpu as IpCpu,
  Cutting as IpCutting,
  Data as IpData,
  Delete as IpDelete,
  Down as IpDown,
  Download as IpDownload,
  Drag as IpDrag,
  Erase as IpErase,
  FileAddition as IpFileAddition,
  FileEditing as IpFileEditing,
  FileJpg as IpFileJpg,
  FileSearch as IpFileSearch,
  FileText as IpFileText,
  Folder as IpFolder,
  FolderOpen as IpFolderOpen,
  FolderPlus as IpFolderPlus,
  FolderSearch as IpFolderSearch,
  FolderUpload as IpFolderUpload,
  Focus as IpFocus,
  FullScreen as IpFullScreen,
  Globe as IpGlobe,
  H1 as IpH1,
  H2 as IpH2,
  H3 as IpH3,
  HardDisk as IpHardDisk,
  Inbox as IpInbox,
  InboxOut as IpInboxOut,
  Info as IpInfo,
  InternalData as IpInternalData,
  Keyboard as IpKeyboard,
  Layers as IpLayers,
  Left as IpLeft,
  Light as IpLight,
  Lightning as IpLightning,
  Link as IpLink,
  LinkOut as IpLinkOut,
  List as IpList,
  ListCheckbox as IpListCheckbox,
  Loading as IpLoading,
  LocalPin as IpLocalPin,
  Login as IpLogin,
  Logout as IpLogout,
  MagicWand as IpMagicWand,
  MapTwo as IpMapTwo,
  MenuFold as IpMenuFold,
  MenuFoldOne as IpMenuFoldOne,
  MenuUnfold as IpMenuUnfold,
  MenuUnfoldOne as IpMenuUnfoldOne,
  Message as IpMessage,
  MessageOne as IpMessageOne,
  Microphone as IpMicrophone,
  Minus as IpMinus,
  More as IpMore,
  Notes as IpNotes,
  OffScreen as IpOffScreen,
  OrderedList as IpOrderedList,
  Paperclip as IpPaperclip,
  Pause as IpPause,
  Pencil as IpPencil,
  Peoples as IpPeoples,
  Pin as IpPin,
  Play as IpPlay,
  PlayOne as IpPlayOne,
  Plug as IpPlug,
  Plus as IpPlus,
  Power as IpPower,
  PreviewClose as IpPreviewClose,
  PreviewOpen as IpPreviewOpen,
  Quote as IpQuote,
  Radio as IpRadio,
  Refresh as IpRefresh,
  Remind as IpRemind,
  Right as IpRight,
  Robot as IpRobot,
  Rocket as IpRocket,
  Rotate as IpRotate,
  RotateOne as IpRotateOne,
  Round as IpRound,
  Save as IpSave,
  Schedule as IpSchedule,
  Search as IpSearch,
  Send as IpSend,
  Server as IpServer,
  Setting as IpSetting,
  SettingTwo as IpSettingTwo,
  Shield as IpShield,
  Shop as IpShop,
  Split as IpSplit,
  Square as IpSquare,
  Star as IpStar,
  Strikethrough as IpStrikethrough,
  Table as IpTable,
  Terminal as IpTerminal,
  TestTube as IpTestTube,
  TextBold as IpTextBold,
  TextItalic as IpTextItalic,
  TextMessage as IpTextMessage,
  TextUnderline as IpTextUnderline,
  TextWrapOverflow as IpTextWrapOverflow,
  Time as IpTime,
  Tips as IpTips,
  Tool as IpTool,
  Transfer as IpTransfer,
  TwoDimensionalCode as IpTwoDimensionalCode,
  Undo as IpUndo,
  Unlink as IpUnlink,
  Up as IpUp,
  UpAndDown as IpUpAndDown,
  Upload as IpUpload,
  User as IpUser,
  ViewGridList as IpViewGridList,
  VoiceOne as IpVoiceOne,
  VoiceOff as IpVoiceOff,
  VolumeNotice as IpVolumeNotice,
} from '@icon-park/react'
import '@icon-park/react/styles/index.css'

export interface IconProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'color'> {
  /** 数字按 px、字符串原样；不传则由 className 决定尺寸（默认 1em） */
  size?: number | string
  className?: string
  /** 描边颜色，默认 currentColor（跟随文字色） */
  color?: string
  /** 兼容 lucide 的 fill 写法（传入会作为 IconPark 主色） */
  fill?: string
  strokeWidth?: number
  style?: React.CSSProperties
}

/** 兼容旧的 `import type { LucideIcon }` 用法（与 lucide 一致，是可转发 ref 的组件） */
export type LucideIcon = React.ForwardRefExoticComponent<IconProps & React.RefAttributes<HTMLSpanElement>>

function adapt(Icon: React.ComponentType<Record<string, unknown>>): LucideIcon {
  // 用 forwardRef 包一层 span 承接 ref：IconPark 图标是普通函数组件、不转发 ref，而 lucide 原生图标会转发。
  // 当图标被塞进 Radix Slot / Tooltip 触发器时，缺少可转发的 ref 会触发 React 告警且导致定位失效。
  // 这里只新增一个 inline-flex 的 ref 锚点 span；className / 尺寸 / 颜色仍落在内层 IconPark 图标上，外观不变。
  const Wrapped = React.forwardRef<HTMLSpanElement, IconProps>(
    ({ size, className, color, fill, strokeWidth, style, ...rest }, ref) =>
      React.createElement(
        'span',
        { ref, style: { display: 'inline-flex' } },
        React.createElement(Icon, {
          size: '100%',
          fill: fill ?? color,
          strokeWidth,
          className,
          style: size != null ? { width: size, height: size, ...style } : style,
          ...rest,
        }),
      ),
  )
  Wrapped.displayName = Icon.displayName ?? 'Icon'
  return Wrapped
}

export const AlarmClock: LucideIcon = adapt(IpAlarmClock)
export const AlertCircle: LucideIcon = adapt(IpAttention)
export const AlertTriangle: LucideIcon = adapt(IpCaution)
export const Archive: LucideIcon = adapt(IpInbox)
export const ArchiveRestore: LucideIcon = adapt(IpInboxOut)
export const ArrowDownFromLine: LucideIcon = adapt(IpArrowDown)
export const ArrowDownIcon: LucideIcon = adapt(IpArrowDown)
export const ArrowDownToLine: LucideIcon = adapt(IpArrowDown)
export const ArrowLeft: LucideIcon = adapt(IpArrowLeft)
export const ArrowLeftFromLine: LucideIcon = adapt(IpArrowLeft)
export const ArrowRight: LucideIcon = adapt(IpArrowRight)
export const ArrowRightFromLine: LucideIcon = adapt(IpArrowRight)
export const ArrowRightLeft: LucideIcon = adapt(IpTransfer)
export const ArrowUpFromLine: LucideIcon = adapt(IpArrowUp)
export const Bell: LucideIcon = adapt(IpRemind)
export const Blocks: LucideIcon = adapt(IpComponents)
export const Bold: LucideIcon = adapt(IpTextBold)
export const BookOpen: LucideIcon = adapt(IpBookOpen)
export const Bot: LucideIcon = adapt(IpRobot)
export const Brain: LucideIcon = adapt(IpBrain)
export const CalendarClock: LucideIcon = adapt(IpSchedule)
export const CalendarDays: LucideIcon = adapt(IpCalendar)
export const CalendarX: LucideIcon = adapt(IpCalendarDot)
export const Camera: LucideIcon = adapt(IpCamera)
export const Check: LucideIcon = adapt(IpCheck)
export const CheckCircle2: LucideIcon = adapt(IpCheckOne)
export const CheckIcon: LucideIcon = adapt(IpCheck)
export const ChevronDown: LucideIcon = adapt(IpDown)
export const ChevronLeft: LucideIcon = adapt(IpLeft)
export const ChevronRight: LucideIcon = adapt(IpRight)
export const ChevronUp: LucideIcon = adapt(IpUp)
export const ChevronsDownUp: LucideIcon = adapt(IpUpAndDown)
export const ChevronsUpDown: LucideIcon = adapt(IpUpAndDown)
export const Circle: LucideIcon = adapt(IpRound)
export const Clipboard: LucideIcon = adapt(IpClipboard)
export const ClipboardList: LucideIcon = adapt(IpChecklist)
export const Clock: LucideIcon = adapt(IpTime)
export const Clock3: LucideIcon = adapt(IpTime)
export const Code: LucideIcon = adapt(IpCode)
export const Code2: LucideIcon = adapt(IpCode)
export const CodeSquare: LucideIcon = adapt(IpCode)
export const Columns: LucideIcon = adapt(IpColumn)
export const Columns2: LucideIcon = adapt(IpColumn)
export const Compass: LucideIcon = adapt(IpCompass)
export const Copy: LucideIcon = adapt(IpCopy)
export const CopyIcon: LucideIcon = adapt(IpCopy)
export const CornerDownLeft: LucideIcon = adapt(IpCornerDownLeft)
export const Cpu: LucideIcon = adapt(IpCpu)
export const Crop: LucideIcon = adapt(IpCutting)
export const Database: LucideIcon = adapt(IpData)
export const Download: LucideIcon = adapt(IpDownload)
export const Eraser: LucideIcon = adapt(IpErase)
export const ExternalLink: LucideIcon = adapt(IpLinkOut)
export const Eye: LucideIcon = adapt(IpPreviewOpen)
export const EyeOff: LucideIcon = adapt(IpPreviewClose)
export const File: LucideIcon = adapt(IpFileText)
export const FileDown: LucideIcon = adapt(IpDownload)
export const FileImage: LucideIcon = adapt(IpFileJpg)
export const FilePenLine: LucideIcon = adapt(IpFileEditing)
export const FilePlus: LucideIcon = adapt(IpFileAddition)
export const FileSearch: LucideIcon = adapt(IpFileSearch)
export const FileText: LucideIcon = adapt(IpFileText)
export const Folder: LucideIcon = adapt(IpFolder)
export const FolderHeart: LucideIcon = adapt(IpFolder)
export const FolderInput: LucideIcon = adapt(IpFolderUpload)
export const FolderOpen: LucideIcon = adapt(IpFolderOpen)
export const FolderPlus: LucideIcon = adapt(IpFolderPlus)
export const FolderSearch: LucideIcon = adapt(IpFolderSearch)
export const Focus: LucideIcon = adapt(IpFocus)
export const GitBranch: LucideIcon = adapt(IpBranch)
/** 会话分叉：三节点分叉图（区别于复制的叠加方块、委派状态的 GitBranch） */
export const GitFork: LucideIcon = adapt(IpFork)
export const Globe: LucideIcon = adapt(IpGlobe)
export const GraduationCap: LucideIcon = adapt(IpBachelorCap)
export const GripVertical: LucideIcon = adapt(IpDrag)
export const HardDrive: LucideIcon = adapt(IpHardDisk)
export const HardDriveDownload: LucideIcon = adapt(IpDownload)
export const Heading1: LucideIcon = adapt(IpH1)
export const Heading2: LucideIcon = adapt(IpH2)
export const Heading3: LucideIcon = adapt(IpH3)
export const ImagePlus: LucideIcon = adapt(IpAddPic)
export const Info: LucideIcon = adapt(IpInfo)
export const InternalData: LucideIcon = adapt(IpInternalData)
export const Italic: LucideIcon = adapt(IpTextItalic)
export const Layers: LucideIcon = adapt(IpLayers)
export const Layers3: LucideIcon = adapt(IpLayers)
export const Lightbulb: LucideIcon = adapt(IpLight)
export const Tips: LucideIcon = adapt(IpTips)
export const Link: LucideIcon = adapt(IpLink)
export const List: LucideIcon = adapt(IpList)
export const ListChecks: LucideIcon = adapt(IpListCheckbox)
export const ListOrdered: LucideIcon = adapt(IpOrderedList)
export const ListTodo: LucideIcon = adapt(IpSchedule)
export const Loader2: LucideIcon = adapt(IpLoading)
export const LogIn: LucideIcon = adapt(IpLogin)
export const LogOut: LucideIcon = adapt(IpLogout)
export const Map: LucideIcon = adapt(IpMapTwo)
export const MapPinOff: LucideIcon = adapt(IpLocalPin)
export const Maximize2: LucideIcon = adapt(IpFullScreen)
export const MessageCircleQuestion: LucideIcon = adapt(IpComments)
export const MessageSquare: LucideIcon = adapt(IpMessage)
export const MessageSquarePlus: LucideIcon = adapt(IpMessageOne)
export const MessageSquareText: LucideIcon = adapt(IpTextMessage)
export const Mic: LucideIcon = adapt(IpMicrophone)
export const MicIcon: LucideIcon = adapt(IpMicrophone)
export const MicOff: LucideIcon = adapt(IpVoiceOff)
export const Minimize2: LucideIcon = adapt(IpOffScreen)
export const Minus: LucideIcon = adapt(IpMinus)
export const MoreHorizontal: LucideIcon = adapt(IpMore)
export const OctagonX: LucideIcon = adapt(IpCloseOne)
export const PanelLeftClose: LucideIcon = adapt(IpMenuFold)
export const PanelLeftOpen: LucideIcon = adapt(IpMenuUnfold)
export const PanelRight: LucideIcon = adapt(IpMenuUnfoldOne)
export const PanelRightClose: LucideIcon = adapt(IpMenuFoldOne)
export const Paperclip: LucideIcon = adapt(IpPaperclip)
export const Pause: LucideIcon = adapt(IpPause)
export const Pencil: LucideIcon = adapt(IpPencil)
export const Pin: LucideIcon = adapt(IpPin)
export const PinOff: LucideIcon = adapt(IpPin)
export const Play: LucideIcon = adapt(IpPlay)
export const PlayCircle: LucideIcon = adapt(IpPlayOne)
export const Plug: LucideIcon = adapt(IpPlug)
export const Plus: LucideIcon = adapt(IpPlus)
export const Power: LucideIcon = adapt(IpPower)
export const PowerOff: LucideIcon = adapt(IpPower)
export const QrCode: LucideIcon = adapt(IpTwoDimensionalCode)
export const Quote: LucideIcon = adapt(IpQuote)
export const Radio: LucideIcon = adapt(IpRadio)
export const RefreshCw: LucideIcon = adapt(IpRefresh)
export const Rocket: LucideIcon = adapt(IpRocket)
export const RotateCcw: LucideIcon = adapt(IpRotateOne)
export const RotateCw: LucideIcon = adapt(IpRotate)
export const Rows: LucideIcon = adapt(IpViewGridList)
export const Save: LucideIcon = adapt(IpSave)
export const Search: LucideIcon = adapt(IpSearch)
export const Send: LucideIcon = adapt(IpSend)
export const SendHorizontal: LucideIcon = adapt(IpSend)
export const Server: LucideIcon = adapt(IpServer)
export const Settings: LucideIcon = adapt(IpSetting)
export const Settings2: LucideIcon = adapt(IpSettingTwo)
export const Shield: LucideIcon = adapt(IpShield)
export const ShieldAlert: LucideIcon = adapt(IpShield)
export const ShieldCheck: LucideIcon = adapt(IpShield)
export const Sparkles: LucideIcon = adapt(IpMagicWand)
export const Split: LucideIcon = adapt(IpSplit)
export const Square: LucideIcon = adapt(IpSquare)
export const SquareCheck: LucideIcon = adapt(IpCheckbox)
export const Star: LucideIcon = adapt(IpStar)
export const StickyNote: LucideIcon = adapt(IpNotes)
export const Store: LucideIcon = adapt(IpShop)
export const Strikethrough: LucideIcon = adapt(IpStrikethrough)
export const Table: LucideIcon = adapt(IpTable)
export const Terminal: LucideIcon = adapt(IpTerminal)
export const TestTube2: LucideIcon = adapt(IpTestTube)
export const Trash2: LucideIcon = adapt(IpDelete)
export const Underline: LucideIcon = adapt(IpTextUnderline)
export const Undo2: LucideIcon = adapt(IpUndo)
export const Unlink: LucideIcon = adapt(IpUnlink)
export const Upload: LucideIcon = adapt(IpUpload)
export const User: LucideIcon = adapt(IpUser)
export const Users: LucideIcon = adapt(IpPeoples)
export const VoiceOne: LucideIcon = adapt(IpVoiceOne)
export const Volume2: LucideIcon = adapt(IpVolumeNotice)
export const WrapText: LucideIcon = adapt(IpTextWrapOverflow)
export const Wrench: LucideIcon = adapt(IpTool)
export const X: LucideIcon = adapt(IpClose)
export const XCircle: LucideIcon = adapt(IpCloseOne)
export const Zap: LucideIcon = adapt(IpLightning)
export const Keyboard: LucideIcon = adapt(IpKeyboard)
export const Palette: LucideIcon = adapt(IpColorCard)
