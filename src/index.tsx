import type { ComponentType } from 'react';
import { DropsWorkspace } from './DropsWorkspace.js';
import './drops.css';

function DropsPane() {
  return <DropsWorkspace />;
}

export const components = {
  'drops-workspace': DropsPane,
} satisfies Record<string, ComponentType>;

export default DropsPane;
