/**
 * The Lucide icons of the app (issue #273), imported each by its own path: the package's index
 * would bring every icon into the bundle (Metro does not tree-shake it, +2.3 MB of JS).
 * Everything else imports them from here, never from `lucide-react-native` (ESLint enforces it).
 * The types stay on the package: `import type { LucideIcon } from 'lucide-react-native'` erases.
 */
import AlignLeft from 'lucide-react-native/icons/align-left';
import Archive from 'lucide-react-native/icons/archive';
import ArrowDown from 'lucide-react-native/icons/arrow-down';
import ArrowRight from 'lucide-react-native/icons/arrow-right';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import ArrowUpRight from 'lucide-react-native/icons/arrow-up-right';
import AudioLines from 'lucide-react-native/icons/audio-lines';
import Ban from 'lucide-react-native/icons/ban';
import Bell from 'lucide-react-native/icons/bell';
import BookOpen from 'lucide-react-native/icons/book-open';
import Bookmark from 'lucide-react-native/icons/bookmark';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Camera from 'lucide-react-native/icons/camera';
import Check from 'lucide-react-native/icons/check';
import ChefHat from 'lucide-react-native/icons/chef-hat';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import CircleCheck from 'lucide-react-native/icons/circle-check';
import CircleDot from 'lucide-react-native/icons/circle-dot';
import CircleX from 'lucide-react-native/icons/circle-x';
import Clock from 'lucide-react-native/icons/clock';
import Dot from 'lucide-react-native/icons/dot';
import Download from 'lucide-react-native/icons/download';
import Dumbbell from 'lucide-react-native/icons/dumbbell';
import EllipsisVertical from 'lucide-react-native/icons/ellipsis-vertical';
import ExternalLink from 'lucide-react-native/icons/external-link';
import Eye from 'lucide-react-native/icons/eye';
import FileSpreadsheet from 'lucide-react-native/icons/file-spreadsheet';
import FileText from 'lucide-react-native/icons/file-text';
import Flag from 'lucide-react-native/icons/flag';
import Footprints from 'lucide-react-native/icons/footprints';
import Globe from 'lucide-react-native/icons/globe';
import House from 'lucide-react-native/icons/house';
import ImageIcon from 'lucide-react-native/icons/image';
import Info from 'lucide-react-native/icons/info';
import LayoutGrid from 'lucide-react-native/icons/layout-grid';
import Link from 'lucide-react-native/icons/link';
import ListChecks from 'lucide-react-native/icons/list-checks';
import MapPin from 'lucide-react-native/icons/map-pin';
import Menu from 'lucide-react-native/icons/menu';
import MessageSquare from 'lucide-react-native/icons/message-square';
import Mic from 'lucide-react-native/icons/mic';
import MicOff from 'lucide-react-native/icons/mic-off';
import Minus from 'lucide-react-native/icons/minus';
import Moon from 'lucide-react-native/icons/moon';
import Mountain from 'lucide-react-native/icons/mountain';
import Package from 'lucide-react-native/icons/package';
import Paperclip from 'lucide-react-native/icons/paperclip';
import Pencil from 'lucide-react-native/icons/pencil';
import PersonStanding from 'lucide-react-native/icons/person-standing';
import Play from 'lucide-react-native/icons/play';
import Plug from 'lucide-react-native/icons/plug';
import Plus from 'lucide-react-native/icons/plus';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import Repeat from 'lucide-react-native/icons/repeat';
import Redo2 from 'lucide-react-native/icons/redo-2';
import Refrigerator from 'lucide-react-native/icons/refrigerator';
import Reply from 'lucide-react-native/icons/reply';
import RotateCcw from 'lucide-react-native/icons/rotate-ccw';
import ScanText from 'lucide-react-native/icons/scan-text';
import Search from 'lucide-react-native/icons/search';
import Settings from 'lucide-react-native/icons/settings';
import ShoppingCart from 'lucide-react-native/icons/shopping-cart';
import SkipForward from 'lucide-react-native/icons/skip-forward';
import SlidersHorizontal from 'lucide-react-native/icons/sliders-horizontal';
import Snowflake from 'lucide-react-native/icons/snowflake';
import Sparkle from 'lucide-react-native/icons/sparkle';
import Square from 'lucide-react-native/icons/square';
import SquarePen from 'lucide-react-native/icons/square-pen';
import Star from 'lucide-react-native/icons/star';
import Sunrise from 'lucide-react-native/icons/sunrise';
import Target from 'lucide-react-native/icons/target';
import Terminal from 'lucide-react-native/icons/terminal';
import Timer from 'lucide-react-native/icons/timer';
import Trash2 from 'lucide-react-native/icons/trash-2';
import TriangleAlert from 'lucide-react-native/icons/triangle-alert';
import Users from 'lucide-react-native/icons/users';
import Volume2 from 'lucide-react-native/icons/volume-2';
import WifiOff from 'lucide-react-native/icons/wifi-off';
import X from 'lucide-react-native/icons/x';

export {
  AlignLeft,
  Archive,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  Ban,
  Bell,
  BookOpen,
  Bookmark,
  CalendarDays,
  Camera,
  Check,
  ChefHat,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleDot,
  CircleX,
  Clock,
  Dot,
  Download,
  Dumbbell,
  EllipsisVertical,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  Flag,
  Footprints,
  Globe,
  House,
  ImageIcon,
  Info,
  LayoutGrid,
  Link,
  ListChecks,
  MapPin,
  Menu,
  MessageSquare,
  Mic,
  MicOff,
  Minus,
  Moon,
  Mountain,
  Package,
  Paperclip,
  Pencil,
  PersonStanding,
  Play,
  Plug,
  Plus,
  Redo2,
  Refrigerator,
  RefreshCw,
  Repeat,
  Reply,
  RotateCcw,
  ScanText,
  Search,
  Settings,
  ShoppingCart,
  SkipForward,
  SlidersHorizontal,
  Snowflake,
  Sparkle,
  Square,
  SquarePen,
  Star,
  Sunrise,
  Target,
  Terminal,
  Timer,
  Trash2,
  TriangleAlert,
  Users,
  Volume2,
  WifiOff,
  X,
};
