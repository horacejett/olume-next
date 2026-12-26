export interface ProjectsRootState {
  path: string;
  source: 'setting' | 'inferred' | 'default';
  exists: boolean;
}
