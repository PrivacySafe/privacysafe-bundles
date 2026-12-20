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
import { makeLogger } from '../../shared/utils/logger.ts';
import { SingleProc } from '../../shared/utils/processes/single.ts';
import type { TutorialService, TutorialState } from '../types.ts';

const log = makeLogger('TutorialService');
const TUTORIAL_FILE = 'tutorial-info.json';

export function tutorialService(appLocalFs: web3n.files.WritableFS): TutorialService {
  const writes = new SingleProc();

  async function getTutorialState(): Promise<TutorialState | undefined> {
    if (!(await appLocalFs.checkFilePresence(TUTORIAL_FILE))) {
      return undefined;
    }
    // Keep filesystem errors distinct from invalid JSON so a failed read cannot reset progress.
    const content = await appLocalFs.readTxtFile(TUTORIAL_FILE);
    try {
      const state: unknown = JSON.parse(content);
      if (state && typeof state === 'object' && 'nextStep' in state) {
        const { nextStep } = state;
        if (nextStep === null || typeof nextStep === 'string') {
          return { nextStep };
        }
      }
      log.warn('Invalid tutorial state. Restarting the tutorial.');
    } catch (err) {
      log.warn('Invalid tutorial JSON. Restarting the tutorial. ', err);
    }
    return undefined;
  }

  async function saveTutorialState(state: TutorialState): Promise<void> {
    await writes.startOrChain(() => appLocalFs.writeJSONFile(TUTORIAL_FILE, state));
  }

  return { getTutorialState, saveTutorialState };
}
