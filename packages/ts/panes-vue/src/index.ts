/** Lays out the panes of a group and exposes the group's controller as `controller`. */
export { default as PaneGroup } from './PaneGroup.vue'
export {
  createPaneGroup,
  providePaneGroup,
  usePaneGroup,
  DEFAULT_FIXED_WIDTH,
  PaneGroupKey,
} from './usePaneGroup.ts'
export type {
  PaneAxis,
  PaneConfig,
  PaneMode,
  PaneRuntime,
  PaneGroupController,
  PaneGroupOptions,
} from './usePaneGroup.ts'
export {
  createPaneIndicatorRegistry,
  createPaneIndicatorPreference,
  BUILT_IN_PANE_INDICATORS,
  DEFAULT_PANE_INDICATOR,
  SPINE_INDICATOR,
  TAB_INDICATOR,
  PEEK_INDICATOR,
  RAIL_INDICATOR,
} from './paneIndicators.ts'
export type {
  PaneIndicatorId,
  PaneIndicatorDefinition,
  PaneIndicatorMenuRequest,
  PaneIndicatorPreference,
  PaneIndicatorRegistry,
} from './paneIndicators.ts'
