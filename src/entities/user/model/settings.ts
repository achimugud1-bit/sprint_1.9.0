export interface Settings {
  clearance: boolean;
  clearanceDate: string | null;
  scenario: 'A' | 'B' | 'C';
  muted: boolean;
  folderMap: Record<string, string>;
  rootName: string;
}

export const DEFAULT_SETTINGS: Settings = {
  clearance: false,
  clearanceDate: null,
  scenario: 'B',
  muted: false,
  folderMap: {},
  rootName: 'sprint',
};
