export type Workspace = { number: number; focused: boolean; empty: boolean; layout: string };
export type Display = { uuid: string; workspaces: Workspace[] };
export type FocusedWindow = {
  id: number;
  app: string;
  layout: string;
  floating: boolean;
  fullscreen: boolean;
};
export type Binding = {
  combo: string;
  modifiers: string[];
  key: string;
  commands: string[];
};
export type ModeBindings = {
  name: string;
  active: boolean;
  bindings: Binding[];
};
export type Settings = {
  workspaces: number;
  defaultLayout: string;
  defaultTiling: boolean;
  borders: boolean;
  animations: boolean;
  dragPlaceholders: boolean;
  statusItem: boolean;
  floatWithoutFullscreen: boolean;
  followAppActivation: boolean;
};
export type ThemeInfo = {
  current: string | null;
  selection: string;
  appearance: string;
};
export type Topic = {
  displays: Display[];
  app: string | null;
  mode: string;
  focusedWindow: FocusedWindow | null;
  enabled: boolean;
  configPath: string | null;
  configError: string | null;
  warnings: string[];
  settings: Settings | null;
  modes: ModeBindings[];
  theme: ThemeInfo | null;
  themes: string[];
  bindingsSupported: boolean;
  lastError: string | null;
};
