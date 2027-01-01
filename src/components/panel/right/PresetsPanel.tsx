import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { PresetImportFailure, PresetListType, usePresets, UserPreset } from '../../../hooks/usePresets';
import { useContextMenu } from '../../../context/ContextMenuContext';
import {
  CopyPlus,
  Edit,
  FileDown,
  FileUp,
  Folder as FolderIcon,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Loader2,
  Plus,
  SortAsc,
  Trash2,
  Users,
  Layers,
  Layers2,
  Crop,
  Save,
  Wrench,
  Star,
  Settings2,
  Camera as CameraIcon,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import ConfigurePresetModal from '../../modals/ConfigurePresetModal';
import CreateFolderModal from '../../modals/CreateFolderModal';
import RenameFolderModal from '../../modals/RenameFolderModal';
import Button from '../../ui/Button';
import Text from '../../ui/Text';
import PanelHeader from '../../ui/PanelHeader';
import Slider from '../../ui/Slider';
import { TextColors, TextVariants, TextWeights } from '../../../types/typography';
import {
  Adjustments,
  ADJUSTMENT_GROUPS,
  CROP_GEOMETRY_KEYS,
  INITIAL_ADJUSTMENTS,
  MaskContainer,
} from '../../../utils/adjustments';
import { cameraDisplayName, getDefaultAdjustments, isSameCamera } from '../../../utils/developDefaults';
import { useSettingsStore } from '../../../store/useSettingsStore';
import { useUIStore } from '../../../store/useUIStore';
import type { CameraDefaults, DevelopDefaultsSettings } from '../../../types/settings';
import { hasAiSubMasks, mergeAiMaskResults, stripAiMaskResults } from '../../../utils/maskUtils';
import { mixWhiteBalance } from '../../../utils/whiteBalance';
import { Invokes } from '../../../types/invokes';
import { OPTION_SEPARATOR, type Option } from '../../../types/ui';
import { Preset } from '../../../types/editor';
import { takeHistoryRecord, useEditorStore } from '../../../store/useEditorStore';
import { debouncedSave, useEditorActions, useHoverPreview } from '../../../hooks/useEditorActions';
import { useRememberedScroll } from '../../../hooks/useRememberedScroll';
import {
  MenuEntry,
  clearPresetSource,
  editorMenu,
  routeLookPatch,
  routeSelectionLook,
  usePresetSource,
} from '../../../store/videoIntegration';

interface DroppableFolderItemProps {
  children: any;
  folder: any;
  isExpanded: boolean;
  isVirtual?: boolean;
  onContextMenu(event: any, folder: any): void;
  onToggle(id: string): void;
}

interface DraggablePresetItemProps {
  onApply(preset: any): void;
  onContextMenu(event: any, preset: any): void;
  onToggleFavorite(): void;
  preset: any;
  dndId?: string;
  disabled?: boolean;
  isActive?: boolean;
  intensity?: number;
  onIntensityChange?: (val: number) => void;
  onDragStateChange?: (isDragging: boolean) => void;
  onHover?: (preset: Preset) => void;
  onLeave?: () => void;
}

interface FolderProps {
  folder: any;
}

interface FolderState {
  isOpen: boolean;
  folder: any;
}

interface ModalState {
  isOpen: boolean;
  preset: Preset | null;
}

interface PresetItemDisplayProps {
  preset: Preset;
  onToggleFavorite?: () => void;
  isActive?: boolean;
  intensity?: number;
  onIntensityChange?: (val: number) => void;
  onDragStateChange?: (isDragging: boolean) => void;
}

interface PresetsPanelProps {
  onNavigateToCommunity(): void;
}

const FAVORITES_FOLDER_ID = 'favorites';

const OPEN_FOLDERS_KEY = 'presetOpenFolders';

const loadOpenFolders = () => {
  try {
    return new Set<string>(JSON.parse(localStorage.getItem(OPEN_FOLDERS_KEY) ?? ''));
  } catch {
    return new Set<string>([FAVORITES_FOLDER_ID]);
  }
};

const itemVariants = {
  hidden: { opacity: 0, x: -15 },
  visible: (i: number) => ({
    opacity: 1,
    x: 0,
    transition: {
      duration: 0.25,
      delay: i * 0.05,
    },
  }),
  exit: { opacity: 0, x: -15, transition: { duration: 0.2 } },
};

const evaluateCurveY = (curve: Array<{ x: number; y: number }>, targetX: number): number => {
  const len = curve.length;
  if (len === 1) return curve[0].y;
  if (targetX <= curve[0].x) return curve[0].y;
  if (targetX >= curve[len - 1].x) return curve[len - 1].y;

  for (let i = 0; i < len - 1; i++) {
    const p2 = curve[i + 1];
    if (targetX <= p2.x) {
      const p1 = curve[i];
      const range = p2.x - p1.x;
      return range === 0 ? p1.y : p1.y + ((targetX - p1.x) / range) * (p2.y - p1.y);
    }
  }
  return targetX;
};

const presetPatch = (preset: Preset): Partial<Adjustments> => {
  const presetMasks = preset.adjustments.masks || [];
  return {
    ...preset.adjustments,
    ...(hasAiSubMasks(presetMasks) ? { masks: stripAiMaskResults(presetMasks) } : {}),
  };
};

const applyPresetAdjustments = (adjustments: Adjustments, preset: Preset): Adjustments => ({
  ...adjustments,
  ...presetPatch(preset),
});

const mixAdjustments = (presetObj: any, intensity: number, initialObj: any = INITIAL_ADJUSTMENTS): any => {
  const fraction = intensity / 100;

  if (fraction === 1) return { ...presetObj };

  const result: any = {};
  const keys = Object.keys(presetObj);

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const presetVal = presetObj[key];
    const initialVal = initialObj[key] !== undefined ? initialObj[key] : (INITIAL_ADJUSTMENTS as any)[key];

    if (fraction === 0) {
      result[key] = initialVal;
    } else if ((CROP_GEOMETRY_KEYS as readonly string[]).includes(key)) {
      result[key] = presetVal;
    } else if (typeof presetVal === 'number') {
      result[key] = typeof initialVal === 'number' ? initialVal + (presetVal - initialVal) * fraction : presetVal;
    } else if (Array.isArray(presetVal)) {
      if (!Array.isArray(initialVal)) {
        result[key] = fraction > 0 ? presetVal : initialVal;
        continue;
      }

      if (presetVal.length > 0 && presetVal[0].x !== undefined && presetVal[0].y !== undefined) {
        const xVals: number[] = [];
        let p1 = 0,
          p2 = 0;
        const len1 = initialVal.length,
          len2 = presetVal.length;

        while (p1 < len1 && p2 < len2) {
          const x1 = initialVal[p1].x,
            x2 = presetVal[p2].x;
          if (x1 < x2) {
            xVals.push(x1);
            p1++;
          } else if (x1 > x2) {
            xVals.push(x2);
            p2++;
          } else {
            xVals.push(x1);
            p1++;
            p2++;
          }
        }
        while (p1 < len1) xVals.push(initialVal[p1++].x);
        while (p2 < len2) xVals.push(presetVal[p2++].x);

        const newCurve = new Array(xVals.length);

        for (let j = 0; j < xVals.length; j++) {
          const x = xVals[j];
          const yInit = evaluateCurveY(initialVal, x);
          const yPreset = evaluateCurveY(presetVal, x);
          const yInterp = yInit + (yPreset - yInit) * fraction;

          newCurve[j] = {
            x,
            y: yInterp < 0 ? 0 : yInterp > 255 ? 255 : yInterp,
          };
        }
        result[key] = newCurve;
      } else {
        result[key] = fraction > 0 ? presetVal : initialVal;
      }
    } else if (presetVal !== null && typeof presetVal === 'object') {
      result[key] = mixAdjustments(presetVal, intensity, initialVal || {});
    } else {
      result[key] = fraction > 0 ? presetVal : initialVal;
    }
  }
  return result;
};

function PresetItemDisplay({
  preset,
  onToggleFavorite,
  isActive,
  intensity,
  onIntensityChange,
  onDragStateChange,
}: PresetItemDisplayProps) {
  const { t } = useTranslation();
  const geometryKeys = ADJUSTMENT_GROUPS.geometry.flatMap((g) => g.keys);

  const supportsMasks = preset.includeMasks ?? (preset.adjustments?.masks && preset.adjustments.masks.length > 0);
  const supportsGeometry =
    preset.includeCropTransform ?? geometryKeys.some((key) => preset.adjustments?.[key] !== undefined);
  const isTool = preset.presetType === 'tool';
  const developDefaults = useSettingsStore((state) => state.appSettings?.developDefaults);
  const defaultForLabel = useMemo(() => {
    const labels: string[] = [];
    if (developDefaults?.presetId === preset.id) labels.push(t('editor.presets.defaultForAllCameras'));
    for (const rule of developDefaults?.cameras ?? []) {
      if (rule.presetId === preset.id) {
        labels.push(t('editor.presets.defaultForCamera', { camera: cameraDisplayName(rule) }));
      }
    }
    return labels.length > 0 ? labels.join(', ') : null;
  }, [developDefaults, preset.id, t]);
  const tooltipContent = useMemo(() => {
    const features = [];
    if (supportsMasks) features.push(t('editor.presets.supports.masks'));
    if (supportsGeometry) features.push(t('editor.presets.supports.cropTransform'));

    if (features.length === 0) return undefined;
    return t('editor.presets.supports.label', { features: features.join(' + ') });
  }, [supportsMasks, supportsGeometry, t]);

  return (
    <div className="group flex flex-col px-2.5 py-1.5 rounded-md bg-surface hover:bg-surface-hover transition-colors cursor-grabbing">
      <div className="flex items-center gap-2">
        <Text color={TextColors.primary} className="grow min-w-0 truncate">
          {preset.name}
        </Text>
        {defaultForLabel && (
          <span className="shrink-0 text-accent" data-tooltip={defaultForLabel}>
            <Star size={12} fill="currentColor" />
          </span>
        )}
        {(isTool || supportsMasks || supportsGeometry) && (
          <div className="flex items-center gap-1.5 shrink-0 text-text-secondary" data-tooltip={tooltipContent}>
            {isTool && <Wrench size={12} aria-label={t('editor.presets.types.tool')} />}
            {supportsMasks && <Layers size={12} />}
            {supportsGeometry && <Crop size={12} />}
          </div>
        )}
        {(onToggleFavorite || preset.favorite) && (
          <button
            type="button"
            aria-label={
              preset.favorite ? t('editor.presets.tooltips.unfavorite') : t('editor.presets.tooltips.favorite')
            }
            className={`shrink-0 self-stretch -my-1.5 -mr-2.5 px-2.5 flex items-center cursor-pointer text-text-secondary hover:text-text-primary transition-opacity ${
              preset.favorite ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
            }`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite?.();
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Star size={12} className={preset.favorite ? 'fill-current text-primary' : ''} />
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {isActive && onIntensityChange && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: 'easeInOut' }}
            className="w-full cursor-auto overflow-hidden"
            onClick={(e: any) => e.stopPropagation()}
            onPointerDown={(e: any) => e.stopPropagation()}
          >
            <div className="mt-2 pb-1">
              <Slider
                min={0}
                max={200}
                defaultValue={100}
                value={intensity ?? 100}
                onChange={(e: any) => onIntensityChange(Number(e.target.value))}
                onDragStateChange={onDragStateChange}
                label={t('editor.presets.amount')}
                step={1}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function FolderItemDisplay({ folder }: FolderProps) {
  return (
    <div className="flex items-center gap-2 p-2 rounded-lg bg-surface cursor-grabbing w-full">
      <div className="p-1">
        <FolderIcon size={18} />
      </div>
      <Text color={TextColors.primary} weight={TextWeights.medium} className="grow truncate select-none">
        {folder.name}
      </Text>
      <Text as="span" weight={TextWeights.medium} className="ml-auto pr-1">
        {folder.children?.length || 0}
      </Text>
    </div>
  );
}

function DraggablePresetItem({
  preset,
  onApply,
  onContextMenu,
  onToggleFavorite,
  dndId,
  disabled,
  isActive,
  intensity,
  onIntensityChange,
  onDragStateChange,
  onHover,
  onLeave,
}: DraggablePresetItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef: setDraggableNodeRef,
    isDragging,
  } = useDraggable({
    id: dndId ?? preset.id,
    data: { type: PresetListType.Preset, preset },
    disabled,
  });

  const { setNodeRef: setDroppableNodeRef, isOver } = useDroppable({
    data: { type: PresetListType.Preset, preset },
    id: dndId ?? preset.id,
    disabled,
  });

  const setCombinedRef = useCallback(
    (node: any) => {
      setDraggableNodeRef(node);
      setDroppableNodeRef(node);
    },
    [setDraggableNodeRef, setDroppableNodeRef],
  );

  const style = {
    borderRadius: '6px',
    opacity: isDragging ? 0.4 : 1,
    outline: isOver ? '2px solid var(--color-primary)' : '2px solid transparent',
    outlineOffset: '-2px',
    touchAction: 'none',
  };

  return (
    <div
      onClick={() => onApply(preset)}
      onContextMenu={(e: any) => onContextMenu(e, { preset })}
      onMouseEnter={() => onHover?.(preset)}
      onMouseLeave={onLeave}
      ref={setCombinedRef}
      style={style}
    >
      <motion.div
        {...listeners}
        {...attributes}
        className="cursor-grab"
        whileTap={{ scale: isActive ? 1 : 0.98 }}
        transition={{ type: 'spring', stiffness: 400, damping: 17 }}
      >
        <PresetItemDisplay
          preset={preset}
          onToggleFavorite={onToggleFavorite}
          isActive={isActive}
          intensity={intensity}
          onIntensityChange={onIntensityChange}
          onDragStateChange={onDragStateChange}
        />
      </motion.div>
    </div>
  );
}

function DroppableFolderItem({
  folder,
  onContextMenu,
  children,
  onToggle,
  isExpanded,
  isVirtual,
}: DroppableFolderItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef: setDraggableNodeRef,
    isDragging,
  } = useDraggable({
    data: { type: PresetListType.Folder, folder },
    id: folder.id,
    disabled: isVirtual,
  });

  const { setNodeRef: setDroppableNodeRef, isOver } = useDroppable({
    data: { type: PresetListType.Folder, folder },
    id: folder.id,
    disabled: isVirtual,
  });

  const style = {
    opacity: isDragging ? 0.4 : 1,
    touchAction: 'none',
  };

  const hasChildren = folder.children && folder.children.length > 0;
  const Icon = isVirtual ? Star : isExpanded ? FolderOpen : FolderIcon;

  return (
    <div
      className={`rounded-lg transition-colors ${isOver ? 'bg-surface-hover' : ''}`}
      ref={setDroppableNodeRef}
      style={style}
    >
      <div
        className={`flex items-center gap-2 p-2 rounded-lg bg-surface ${isVirtual ? 'cursor-pointer' : 'cursor-grab'}`}
        onClick={() => onToggle(folder.id)}
        onContextMenu={isVirtual ? undefined : (e: any) => onContextMenu(e, { folder })}
        ref={setDraggableNodeRef}
        {...listeners}
        {...attributes}
      >
        <Icon className={`m-1 shrink-0 ${isExpanded ? 'text-primary' : 'text-text-secondary'}`} size={18} />
        <Text color={TextColors.primary} weight={TextWeights.medium} className="grow truncate select-none">
          {folder.name}
        </Text>
        <Text as="span" variant={TextVariants.small} color={TextColors.secondary} className="ml-auto pr-1">
          {folder.children?.length || 0}
        </Text>
      </div>
      <AnimatePresence initial={false}>
        {isExpanded && hasChildren && (
          <motion.div
            animate={{ height: 'auto', opacity: 1 }}
            className="ml-4 pl-2 border-l-[1.5px] border-border-color/50 space-y-1 overflow-hidden pt-1"
            exit={{ height: 0, opacity: 0 }}
            initial={{ height: 0, opacity: 0 }}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function RootDroppableArea({
  children,
  isReady,
  onContextMenu,
}: {
  children: React.ReactNode;
  isReady: boolean;
  onContextMenu: (e: any) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: 'root' });
  const { scrollRef, handleScroll } = useRememberedScroll('presetsScroll', isReady);
  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node);
      scrollRef.current = node;
    },
    [setNodeRef, scrollRef],
  );

  return (
    <div
      className={`grow overflow-y-auto p-3 pr-0.5 [scrollbar-gutter:stable] space-y-1 rounded-lg transition-colors ${isOver ? 'bg-surface-hover' : ''}`}
      onContextMenu={onContextMenu}
      onScroll={handleScroll}
      ref={setRefs}
    >
      {children}
    </div>
  );
}

export default function PresetsPanel({ onNavigateToCommunity }: PresetsPanelProps) {
  const { t } = useTranslation();
  const selectedImage = useEditorStore((s) => s.selectedImage);
  const adjustments = useEditorStore((s) => s.adjustments);
  const setEditor = useEditorStore((s) => s.setEditor);
  const { setAdjustments } = useEditorActions();
  const hoverPreview = useHoverPreview();
  const presetSource = usePresetSource((s) => s.source);

  const {
    addFolder,
    addPreset,
    configurePreset,
    deleteItem,
    duplicatePreset,
    exportPresetsToFile,
    importPresetsFromFiles,
    importPresetsFromFolders,
    isLoading,
    movePreset,
    overwritePreset,
    presets,
    renameItem,
    reorderItems,
    sortAllPresetsAlphabetically,
    toggleFavorite,
  } = usePresets(presetSource ?? adjustments);
  const { showContextMenu } = useContextMenu();
  const [isImportingFolder, setIsImportingFolder] = useState(false);
  const [configureModalState, setConfigureModalState] = useState<ModalState>({ isOpen: false, preset: null });
  const [isAddFolderModalOpen, setIsAddFolderModalOpen] = useState(false);
  const [renameFolderState, setRenameFolderState] = useState<FolderState>({ isOpen: false, folder: null });
  const [expandedFolders, setExpandedFolders] = useState(loadOpenFolders);
  const [activeItem, setActiveItem] = useState<any>(null);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);

  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [presetIntensity, setPresetIntensity] = useState<number>(100);
  const [isActivePresetExpanded, setIsActivePresetExpanded] = useState(true);

  const activeView = useUIStore((s) => s.activeView);

  const hiddenPresetMasks = useRef<Array<MaskContainer> | null>(null);

  useEffect(() => {
    localStorage.setItem(OPEN_FOLDERS_KEY, JSON.stringify([...expandedFolders]));
  }, [expandedFolders]);

  useEffect(() => {
    if (presetSource) setConfigureModalState({ isOpen: true, preset: null });
  }, [presetSource]);

  const closeConfigureModal = () => {
    setConfigureModalState({ isOpen: false, preset: null });
    clearPresetSource();
  };

  const handleDragStateChange = useCallback(
    (isDragging: boolean) => {
      setEditor({ isSliderDragging: isDragging });
    },
    [setEditor],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 10,
      },
    }),
  );

  const allItemsMap = useMemo(() => {
    const map = new Map();
    presets.forEach((item: any) => {
      if (item.preset) {
        map.set(item.preset.id, { type: PresetListType.Preset, data: item.preset });
      } else if (item.folder) {
        map.set(item.folder.id, { type: PresetListType.Folder, data: item.folder });
        item.folder.children.forEach((p: any) => map.set(p.id, { type: PresetListType.Preset, data: p }));
      }
    });
    return map;
  }, [presets]);

  const itemParentMap = useMemo(() => {
    const map = new Map();
    presets.forEach((item: UserPreset) => {
      if (item.preset) {
        map.set(item.preset.id, null);
      } else if (item.folder) {
        map.set(item.folder.id, null);
        item.folder.children.forEach((p: UserPreset) => {
          if (!item?.folder) {
            return;
          }
          map.set(p.id, item.folder.id);
        });
      }
    });
    return map;
  }, [presets]);

  const toggleFolder = (folderId: string) => {
    setExpandedFolders((prev: Set<string>) => {
      const newSet = new Set(prev);
      if (newSet.has(folderId)) {
        newSet.delete(folderId);
      } else {
        newSet.add(folderId);
      }
      return newSet;
    });
  };

  useEffect(() => {
    if (!selectedImage?.isReady) setActivePresetId(null);
  }, [selectedImage?.path, selectedImage?.isReady]);

  const resolvePresetAiMasks = useCallback(
    (presetName: string) => {
      const { selectedImage, adjustments: applied } = useEditorStore.getState();
      const path = selectedImage?.path;
      if (!path) return;

      debouncedSave.flush();
      invoke(Invokes.ApplyAdjustmentsToPaths, {
        paths: [path],
        adjustments: applied,
        ...(takeHistoryRecord(applied) ?? { historyKind: 'preset', historyLabel: presetName }),
      })
        .then(() => invoke<any>(Invokes.LoadMetadata, { path }))
        .then((meta) => {
          if (!meta?.adjustments?.masks || useEditorStore.getState().selectedImage?.path !== path) return;
          setEditor((state) => ({
            adjustments: {
              ...state.adjustments,
              masks: mergeAiMaskResults(state.adjustments.masks || [], meta.adjustments.masks),
            },
          }));
        })
        .catch((err) => console.error('Failed to resolve preset AI masks:', err));
    },
    [setEditor],
  );

  const handlePresetHover = (preset: Preset) => {
    if (activeItem || preset.id === activePresetId || activeView !== 'editor') {
      hoverPreview.show(null);
      return;
    }
    hoverPreview.show((current) => applyPresetAdjustments(current, preset));
  };

  const handleApplyPreset = (preset: Preset) => {
    if (!selectedImage) return;
    hoverPreview.show(null);
    hiddenPresetMasks.current = null;

    if (routeLookPatch(presetPatch(preset))) return;

    if (activePresetId === preset.id) {
      setIsActivePresetExpanded((expanded) => !expanded);
      return;
    }

    setActivePresetId(preset.id);
    setIsActivePresetExpanded(true);
    setPresetIntensity(100);

    setAdjustments(
      (prevAdjustments: Adjustments) => applyPresetAdjustments(prevAdjustments, preset),
      `${t('editor.presets.types.preset')}: ${preset.name}`,
      { historyKind: 'preset', historyLabel: preset.name },
    );

    if (hasAiSubMasks(preset.adjustments.masks || [])) {
      resolvePresetAiMasks(preset.name);
    }
  };

  const handleIntensityChange = useCallback(
    (preset: Preset, intensity: number) => {
      setPresetIntensity(intensity);
      const { masks: presetMasks, ...presetAdjustments } = preset.adjustments;
      const defaults = getDefaultAdjustments();
      const mixed = mixAdjustments(presetAdjustments, intensity, defaults);
      const startWhiteBalance = defaults.whiteBalance ?? useEditorStore.getState().selectedImage?.asShotWhiteBalance;
      if (intensity > 0 && presetAdjustments.whiteBalance && startWhiteBalance) {
        mixed.whiteBalance = mixWhiteBalance(startWhiteBalance, presetAdjustments.whiteBalance, intensity / 100);
      }
      if (presetAdjustments.lutPath) {
        mixed.lutIntensity =
          intensity === 0
            ? defaults.lutIntensity
            : Math.min(100, ((presetAdjustments.lutIntensity ?? 100) * intensity) / 100);
      }
      let resolveMasks = false;

      if (presetMasks !== undefined) {
        const currentMasks = useEditorStore.getState().adjustments.masks;
        if (intensity === 0) {
          if (currentMasks?.length) hiddenPresetMasks.current = currentMasks;
          mixed.masks = INITIAL_ADJUSTMENTS.masks;
        } else if (hiddenPresetMasks.current || !currentMasks?.length) {
          const restoredMasks = hiddenPresetMasks.current || stripAiMaskResults(presetMasks);
          hiddenPresetMasks.current = null;
          resolveMasks = hasAiSubMasks(restoredMasks, true);
          mixed.masks = restoredMasks;
        }
      }

      setAdjustments((prev: Adjustments) => ({
        ...prev,
        ...mixed,
      }));
      if (resolveMasks) resolvePresetAiMasks(preset.name);
    },
    [setAdjustments, resolvePresetAiMasks],
  );

  const handleSaveConfiguredPreset = async (
    name: string,
    includeMasks: boolean,
    includeCropTransform: boolean,
    presetType: 'tool' | 'style',
  ) => {
    if (configureModalState.preset) {
      configurePreset(configureModalState.preset.id, name, includeMasks, includeCropTransform, presetType);
    } else {
      addPreset(name, null, includeMasks, includeCropTransform, presetType);
    }
    closeConfigureModal();
  };

  const handleAddFolder = (name: string) => {
    addFolder(name);
    setIsAddFolderModalOpen(false);
  };

  const handleRenameFolderSave = (newName: string) => {
    if (renameFolderState.folder) {
      renameItem(renameFolderState.folder.id, newName);
    }
    setRenameFolderState({ isOpen: false, folder: null });
  };

  const handleDeleteItem = (id: string | null, isFolder = false) => {
    setDeletingItemId(id);
    if (!id) {
      return;
    }

    setTimeout(() => {
      deleteItem(id);
      if (isFolder) {
        setExpandedFolders((prev: Set<string>) => {
          const newSet = new Set(prev);
          newSet.delete(id);
          return newSet;
        });
      }
    }, 300);
  };

  const handleDragStart = (event: any) => {
    hoverPreview.show(null);
    setActiveItem(allItemsMap.get(event.active.id) ?? null);
  };

  const handleDragEnd = (event: any) => {
    const { active, over } = event;
    setActiveItem(null);

    const activeId = active.id;
    const activeParentId = itemParentMap.get(activeId);
    const activeType = active.data.current?.type;

    if (!over) {
      if (activeParentId !== null) {
        movePreset(activeId, null, null);
      }
      return;
    }

    if (active.id === over.id) {
      return;
    }

    const overId = over.id;
    const overParentId = itemParentMap.get(overId);
    const overType = over.data.current?.type;

    const targetFolderId = overType === PresetListType.Folder ? overId : overParentId;

    if (activeType === PresetListType.Folder) {
      if (targetFolderId && targetFolderId !== activeId) {
        reorderItems(activeId, targetFolderId);
      }
      return;
    }

    if (activeType === PresetListType.Preset && targetFolderId) {
      if (activeParentId !== targetFolderId) {
        movePreset(activeId, targetFolderId);
        setExpandedFolders((prev: Set<string>) => new Set(prev).add(targetFolderId));
      } else {
        reorderItems(activeId, overId);
      }
      return;
    }

    if (activeParentId !== null && !targetFolderId) {
      movePreset(activeId, null, overId);
      return;
    }

    if (activeParentId === null && !targetFolderId) {
      reorderItems(activeId, overId);
      return;
    }
  };

  const reportImportFailure = (failure: PresetImportFailure) => {
    console.error(`Failed to import ${failure.fileName}: ${failure.error}`);
    toast.error(t('editor.presets.toasts.importFailed', { fileName: failure.fileName, error: failure.error }));
  };

  const handleImportPresets = async () => {
    try {
      const isAndroid = useSettingsStore.getState().osPlatform === 'android';
      const selectedPaths = await openDialog({
        filters: isAndroid
          ? []
          : [
              { name: t('editor.presets.dialog.allPresetFiles'), extensions: ['rrpreset', 'xmp', 'lrtemplate'] },
              { name: t('editor.presets.dialog.rapidRawPreset'), extensions: ['rrpreset'] },
              { name: t('editor.presets.dialog.legacyPreset'), extensions: ['xmp', 'lrtemplate'] },
            ],
        multiple: true,
        title: t('editor.presets.dialog.importPresetsTitle'),
      });

      if (!selectedPaths) {
        return;
      }

      const paths = Array.isArray(selectedPaths) ? selectedPaths : [selectedPaths];
      if (paths.length === 0) {
        return;
      }

      const { failures } = await importPresetsFromFiles(paths);

      failures.forEach(reportImportFailure);
    } catch (error) {
      console.error('Failed to import presets:', error);
    }
  };

  const handleImportPresetFolder = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: true,
        title: t('editor.presets.dialog.importFolderTitle'),
      });
      const folderPaths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (folderPaths.length === 0) {
        return;
      }

      setIsImportingFolder(true);
      const { failures } = await importPresetsFromFolders(folderPaths);

      failures.forEach(reportImportFailure);
    } catch (error) {
      console.error('Failed to import preset folder:', error);
    } finally {
      setIsImportingFolder(false);
    }
  };

  const handleExport = async (item: UserPreset) => {
    const isFolder = !!item.folder;
    const name = isFolder ? item.folder?.name : item.preset?.name;
    const itemsToExport = [item];

    try {
      const filePath = await saveDialog({
        defaultPath: `${name}.rrpreset`.replace(/[<>:"/\\|?*]/g, '_'),
        filters: [{ name: t('editor.presets.dialog.presetFile'), extensions: ['rrpreset'] }],
        title: t('editor.presets.dialog.exportTitle', {
          type: isFolder ? t('editor.presets.types.folder') : t('editor.presets.types.preset'),
        }),
      });

      if (filePath) {
        await exportPresetsToFile(itemsToExport, filePath);
      }
    } catch (error) {
      console.error(`Failed to export ${isFolder ? PresetListType.Folder : PresetListType.Preset}:`, error);
    }
  };

  const handleExportAllPresets = async () => {
    if (presets.length === 0) {
      return;
    }
    try {
      const filePath = await saveDialog({
        defaultPath: 'all_presets.rrpreset',
        filters: [{ name: t('editor.presets.dialog.presetFile'), extensions: ['rrpreset'] }],
        title: t('editor.presets.dialog.exportAllTitle'),
      });

      if (filePath) {
        await exportPresetsToFile(presets, filePath);
      }
    } catch (error) {
      console.error('Failed to export all presets:', error);
    }
  };

  const defaultPresetOptions = (presetId: string | undefined): Option[] => {
    const { appSettings, handleSettingsChange } = useSettingsStore.getState();
    if (!presetId || !appSettings) return [];
    const developDefaults: DevelopDefaultsSettings = appSettings.developDefaults ?? {};
    const saveDefaults = (patch: Partial<DevelopDefaultsSettings>) =>
      handleSettingsChange({ ...appSettings, developDefaults: { ...developDefaults, ...patch } });

    const isAllCamerasDefault = developDefaults.presetId === presetId;
    const options: Option[] = [
      {
        icon: Star,
        label: isAllCamerasDefault
          ? t('editor.presets.menu.unsetDefaultAllCameras')
          : t('editor.presets.menu.setDefaultAllCameras'),
        onClick: () => saveDefaults({ presetId: isAllCamerasDefault ? null : presetId }),
      },
    ];

    const camera = useEditorStore.getState().imageDefaults?.camera;
    if (camera) {
      const rules = developDefaults.cameras ?? [];
      const ruleIndex = rules.findIndex((rule) => isSameCamera(rule, camera));
      const rule: CameraDefaults | undefined = rules[ruleIndex];
      const isCameraDefault = rule?.presetId === presetId;
      const name = cameraDisplayName(camera);
      options.push({
        icon: CameraIcon,
        label: isCameraDefault
          ? t('editor.presets.menu.unsetDefaultForCamera', { camera: name })
          : t('editor.presets.menu.setDefaultForCamera', { camera: name }),
        onClick: () => {
          let cameras: CameraDefaults[];
          if (!rule) {
            cameras = [...rules, { ...camera, presetId }];
          } else if (isCameraDefault) {
            cameras = rules.filter((_, i) => i !== ruleIndex);
          } else {
            cameras = rules.map((r, i) => (i === ruleIndex ? { ...r, presetId } : r));
          }
          saveDefaults({ cameras });
        },
      });
    }
    return options;
  };

  const handleContextMenu = (event: any, item: UserPreset) => {
    event.preventDefault();
    event.stopPropagation();

    const isFolder = !!item.folder;
    const data = isFolder ? item.folder : item.preset;

    let options: Array<MenuEntry>;
    if (isFolder) {
      options = [
        {
          icon: Edit,
          label: t('editor.presets.menu.renameFolder'),
          onClick: () => setRenameFolderState({ isOpen: true, folder: data }),
        },
        {
          icon: FileDown,
          label: t('editor.presets.menu.exportFolder'),
          onClick: () => handleExport(item),
        },
        { type: OPTION_SEPARATOR },
        {
          icon: Trash2,
          isDestructive: true,
          label: t('editor.presets.menu.deleteFolder'),
          onClick: () => handleDeleteItem(data?.id ?? null, true),
        },
      ];
    } else {
      options = [
        {
          projectOnly: true,
          icon: Layers2,
          label: t('video.presets.applyToSelection'),
          onClick: () => routeSelectionLook(presetPatch(data as Preset)),
        },
        { projectOnly: true, type: OPTION_SEPARATOR },
        {
          icon: Save,
          label: t('editor.presets.menu.overwrite'),
          onClick: () => overwritePreset(data?.id ?? null),
        },
        {
          icon: Settings2,
          label: t('editor.presets.menu.configurePreset'),
          onClick: () => setConfigureModalState({ isOpen: true, preset: data as Preset }),
        },
        { type: OPTION_SEPARATOR },
        ...defaultPresetOptions(data?.id),
        { type: OPTION_SEPARATOR },
        {
          icon: CopyPlus,
          label: t('editor.presets.menu.duplicatePreset'),
          onClick: () => duplicatePreset(data?.id ?? null),
        },
        {
          icon: FileDown,
          label: t('editor.presets.menu.exportPreset'),
          onClick: () => handleExport(item),
        },
        { type: OPTION_SEPARATOR },
        {
          icon: Trash2,
          isDestructive: true,
          label: t('editor.presets.menu.deletePreset'),
          onClick: () => handleDeleteItem(data?.id ?? null, false),
        },
      ];
    }

    showContextMenu(event.clientX, event.clientY, editorMenu(options));
  };

  const handleBackgroundContextMenu = (event: any) => {
    if (!event.currentTarget.contains(event.target)) {
      return;
    }
    event.preventDefault();
    const options = [
      {
        icon: Plus,
        label: t('editor.presets.menu.newPreset'),
        onClick: () => setConfigureModalState({ isOpen: true, preset: null }),
      },
      {
        icon: FolderPlus,
        label: t('editor.presets.menu.newFolder'),
        onClick: () => setIsAddFolderModalOpen(true),
      },
      { type: OPTION_SEPARATOR },
      {
        disabled: presets.length === 0,
        icon: SortAsc,
        label: t('editor.presets.menu.sortAll'),
        onClick: sortAllPresetsAlphabetically,
      },
    ];
    showContextMenu(event.clientX, event.clientY, options);
  };

  const folders = useMemo(() => presets.filter((item: UserPreset) => item.folder), [presets]);
  const rootPresets = useMemo(() => presets.filter((item: UserPreset) => item.preset), [presets]);
  const favoritesFolder = useMemo(
    () => ({
      id: FAVORITES_FOLDER_ID,
      name: t('editor.presets.favorites'),
      children: presets
        .flatMap((item: UserPreset) => (item.folder ? item.folder.children : item.preset ? [item.preset] : []))
        .filter((p: Preset) => p.favorite && p.id !== deletingItemId),
    }),
    [presets, deletingItemId, t],
  );

  return (
    <DndContext id="presets-panel-dnd" sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
      <div className="flex flex-col h-full">
        <PanelHeader title={t('editor.presets.title')}>
          <button
            className="p-2 rounded-full hover:bg-surface transition-colors"
            onClick={onNavigateToCommunity}
            data-tooltip={t('editor.presets.tooltips.explore')}
          >
            <Users size={18} />
          </button>
          <button
            className="p-2 rounded-full hover:bg-surface transition-colors"
            disabled={isLoading}
            onClick={handleImportPresets}
            data-tooltip={t('editor.presets.tooltips.import')}
          >
            <FileUp size={18} />
          </button>
          <button
            className="p-2 rounded-full hover:bg-surface transition-colors"
            disabled={isLoading}
            onClick={handleImportPresetFolder}
            data-tooltip={t('editor.presets.tooltips.importFolder')}
          >
            {isImportingFolder ? <Loader2 size={18} className="animate-spin" /> : <FolderInput size={18} />}
          </button>
          <button
            className="p-2 rounded-full hover:bg-surface transition-colors"
            disabled={presets.length === 0 || isLoading}
            onClick={handleExportAllPresets}
            data-tooltip={t('editor.presets.tooltips.export')}
          >
            <FileDown size={18} />
          </button>
          <button
            className="p-2 rounded-full hover:bg-surface transition-colors"
            disabled={isLoading}
            onClick={() => setConfigureModalState({ isOpen: true, preset: null })}
            data-tooltip={t('editor.presets.tooltips.saveNew')}
          >
            <Plus size={18} />
          </button>
        </PanelHeader>

        <RootDroppableArea isReady={presets.length > 0} onContextMenu={handleBackgroundContextMenu}>
          {isLoading && presets.length === 0 ? (
            <Text
              as="div"
              variant={TextVariants.heading}
              color={TextColors.secondary}
              weight={TextWeights.normal}
              className="text-center mt-4"
            >
              <Loader2 size={14} className="animate-spin inline-block mr-2" /> {t('editor.presets.status.loading')}
            </Text>
          ) : !isLoading && presets.length === 0 ? (
            <div className="text-center text-text-secondary flex flex-col items-center gap-4 pt-4">
              <Text className="max-w-xs">{t('editor.presets.status.empty')}</Text>
              <Button variant="secondary" onClick={onNavigateToCommunity}>
                <Users size={16} className="mr-2" />
                {t('editor.presets.status.getCommunity')}
              </Button>
            </div>
          ) : (
            <>
              {favoritesFolder.children.length > 0 && (
                <DroppableFolderItem
                  folder={favoritesFolder}
                  isExpanded={expandedFolders.has(FAVORITES_FOLDER_ID)}
                  isVirtual
                  onContextMenu={handleContextMenu}
                  onToggle={toggleFolder}
                >
                  {favoritesFolder.children.map((preset: Preset) => (
                    <DraggablePresetItem
                      key={preset.id}
                      dndId={`${FAVORITES_FOLDER_ID}:${preset.id}`}
                      disabled
                      onApply={handleApplyPreset}
                      onContextMenu={(e: any) => handleContextMenu(e, { preset })}
                      onToggleFavorite={() => toggleFavorite(preset.id)}
                      preset={preset}
                      isActive={preset.id === activePresetId && isActivePresetExpanded}
                      intensity={preset.id === activePresetId ? presetIntensity : 100}
                      onIntensityChange={(val) => handleIntensityChange(preset, val)}
                      onDragStateChange={handleDragStateChange}
                      onHover={handlePresetHover}
                      onLeave={hoverPreview.leave}
                    />
                  ))}
                </DroppableFolderItem>
              )}
              <AnimatePresence>
                {folders
                  .filter((item: UserPreset) => item.folder?.id !== deletingItemId)
                  .map((item: UserPreset, index: number) => (
                    <motion.div
                      animate="visible"
                      custom={index}
                      exit="exit"
                      initial="hidden"
                      key={item.folder?.id}
                      layout="position"
                      variants={itemVariants}
                    >
                      <DroppableFolderItem
                        folder={item.folder}
                        isExpanded={item.folder?.id ? expandedFolders.has(item.folder?.id) : false}
                        onContextMenu={(e: any) => handleContextMenu(e, item)}
                        onToggle={toggleFolder}
                      >
                        <AnimatePresence>
                          {item.folder?.children
                            .filter((preset: Preset) => preset.id !== deletingItemId)
                            .map((preset: Preset) => (
                              <motion.div
                                exit={{ opacity: 0, x: -15, transition: { duration: 0.2 } }}
                                key={preset.id}
                                layout="position"
                              >
                                <DraggablePresetItem
                                  onApply={handleApplyPreset}
                                  onContextMenu={(e: any) => handleContextMenu(e, { preset })}
                                  onToggleFavorite={() => toggleFavorite(preset.id)}
                                  preset={preset}
                                  isActive={preset.id === activePresetId && isActivePresetExpanded}
                                  intensity={preset.id === activePresetId ? presetIntensity : 100}
                                  onIntensityChange={(val) => handleIntensityChange(preset, val)}
                                  onDragStateChange={handleDragStateChange}
                                  onHover={handlePresetHover}
                                  onLeave={hoverPreview.leave}
                                />
                              </motion.div>
                            ))}
                        </AnimatePresence>
                      </DroppableFolderItem>
                    </motion.div>
                  ))}
              </AnimatePresence>
              <AnimatePresence>
                {rootPresets
                  .filter((item: UserPreset) => item.preset?.id !== deletingItemId)
                  .map((item: UserPreset, index: number) => (
                    <motion.div
                      animate="visible"
                      custom={folders.length + index}
                      exit="exit"
                      initial="hidden"
                      key={item.preset?.id}
                      layout="position"
                      variants={itemVariants}
                    >
                      <DraggablePresetItem
                        onApply={handleApplyPreset}
                        onContextMenu={(e: any) => handleContextMenu(e, item)}
                        onToggleFavorite={() => item.preset && toggleFavorite(item.preset.id)}
                        preset={item.preset}
                        isActive={item.preset?.id === activePresetId && isActivePresetExpanded}
                        intensity={item.preset?.id === activePresetId ? presetIntensity : 100}
                        onIntensityChange={(val) => handleIntensityChange(item.preset as Preset, val)}
                        onHover={handlePresetHover}
                        onLeave={hoverPreview.leave}
                      />
                    </motion.div>
                  ))}
              </AnimatePresence>
            </>
          )}
        </RootDroppableArea>

        <ConfigurePresetModal
          isOpen={configureModalState.isOpen}
          initialPreset={configureModalState.preset}
          onClose={closeConfigureModal}
          onSave={handleSaveConfiguredPreset}
        />
        <CreateFolderModal
          isOpen={isAddFolderModalOpen}
          onClose={() => setIsAddFolderModalOpen(false)}
          onSave={handleAddFolder}
        />
        <RenameFolderModal
          currentName={renameFolderState.folder?.name}
          isOpen={renameFolderState.isOpen}
          onClose={() => setRenameFolderState({ isOpen: false, folder: null })}
          onSave={handleRenameFolderSave}
        />
      </div>
      <DragOverlay>
        {activeItem ? (
          activeItem.type === 'preset' ? (
            <PresetItemDisplay preset={activeItem.data} />
          ) : (
            <FolderItemDisplay folder={activeItem.data} />
          )
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
