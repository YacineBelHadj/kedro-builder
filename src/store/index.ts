import { combineReducers, configureStore, createAction } from '@reduxjs/toolkit';
import projectReducer from '../features/project/projectSlice';
import nodesReducer from '../features/nodes/nodesSlice';
import datasetsReducer from '../features/datasets/datasetsSlice';
import connectionsReducer from '../features/connections/connectionsSlice';
import onboardingReducer from '../features/onboarding/onboardingSlice';
import uiReducer from '../features/ui/uiSlice';
import validationReducer from '../features/validation/validationSlice';
import themeReducer from '../features/theme/themeSlice';
import { autoSaveMiddleware } from './middleware/autoSaveMiddleware';
import { preferencesMiddleware } from './middleware/preferencesMiddleware';
import type { createCanvas } from '../infrastructure/openProject/model';
export const openCanvas = createAction<ReturnType<typeof createCanvas>>('project/openCanvas');

const appReducer = combineReducers({
  project: projectReducer,
  nodes: nodesReducer,
  datasets: datasetsReducer,
  connections: connectionsReducer,
  onboarding: onboardingReducer,
  ui: uiReducer,
  validation: validationReducer,
  theme: themeReducer,
});

function asEntities<T extends { id: string }>(items: T[]) {
  return { byId: Object.fromEntries(items.map(item => [item.id, item])), allIds: items.map(item => item.id) };
}

export const store = configureStore({
  reducer(state: ReturnType<typeof appReducer> | undefined, action: Parameters<typeof appReducer>[1]) {
    if (!openCanvas.match(action)) return appReducer(state, action);
    const fresh = appReducer(undefined, { type: '@@INIT' });
    const { project, nodes, datasets, connections } = action.payload;
    return {
      ...fresh,
      theme: state?.theme ?? fresh.theme,
      onboarding: state?.onboarding ?? fresh.onboarding,
      ui: { ...fresh.ui, hasActiveProject: true },
      project: { current: project },
      nodes: { ...fresh.nodes, ...asEntities(nodes) },
      datasets: { ...fresh.datasets, ...asEntities(datasets) },
      connections: { ...fresh.connections, ...asEntities(connections) },
    };
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: {
        // Ignore these action types
        ignoredActions: ['persist/PERSIST'],
      },
    }).concat(preferencesMiddleware, autoSaveMiddleware),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
