/*
 Copyright (C) 2026 3NSoft Inc.

 This program is free software: you can redistribute it and/or modify it under
 the terms of the GNU General Public License as published by the Free Software
 Foundation, either version 3 of the License, or (at your option) any later
 version.

 This program is distributed in the hope that it will be useful, but
 WITHOUT ANY WARRANTY; without even the implied warranty of
 MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 See the GNU General Public License for more details.

 You should have received a copy of the GNU General Public License along with
 this program. If not, see <http://www.gnu.org/licenses/>.
*/
export const tutorialSteps = [
  { id: 'create', side: 'right' },
  { id: 'mount', side: 'right', glow: { padding: 2, radius: 4 } },
  { id: 'local', side: 'right', glow: { padding: 1, radius: 6 } },
  { id: 'device', side: 'right', glow: { padding: 1, radius: 6 } },
  { id: 'favorites', side: 'right', glow: { padding: 6, radius: 6 } },
  { id: 'view', side: 'bottom', glow: { padding: 0, radius: 16 } },
  { id: 'split', side: 'bottom', glow: { padding: 0, radius: 16 } },
  { id: 'menu', side: 'left' },
  { id: 'settings', side: 'left' },
  { id: 'userFolders', side: 'bottom', glow: { padding: 6, radius: 6 } },
  { id: 'systemFolders', side: 'top', glow: { padding: 6, radius: 6 } },
  { id: 'repeat', side: 'left' },
] as const;
