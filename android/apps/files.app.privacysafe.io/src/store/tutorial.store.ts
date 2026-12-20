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
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { tutorialSteps } from '@/data/tutorial';
import { appStorageSrv } from '@/services/services-provider';
import { makeLogger } from '@shared/utils/logger';

const log = makeLogger('TutorialStore');

export const useTutorialStore = defineStore('tutorial', () => {
  const menuOpen = ref(false);
  const stepIndex = ref(-1);
  const current = computed(() => tutorialSteps[stepIndex.value] ?? null);
  const settingsOpen = computed(
    () => current.value?.id === 'userFolders' || current.value?.id === 'systemFolders',
  );
  const active = computed(() => current.value !== null);
  let started = false;
  let generation = 0;

  function save(nextStep: string | null) {
    appStorageSrv.saveTutorialState({ nextStep }).catch(err => {
      log.error('Could not save tutorial progress. ', err);
    });
  }

  function showStep(index: number) {
    generation += 1;
    stepIndex.value = index;
    menuOpen.value = current.value?.id === 'settings' || current.value?.id === 'repeat';
  }

  function cleanup() {
    generation += 1;
    stepIndex.value = -1;
    menuOpen.value = false;
  }

  function dismiss() {
    cleanup();
    save(null);
  }

  function next() {
    if (!current.value) {
      return;
    }
    const index = stepIndex.value + 1;
    if (index === tutorialSteps.length) {
      dismiss();
    } else {
      showStep(index);
    }
  }

  async function start() {
    if (started) {
      return;
    }
    started = true;
    const run = generation;
    try {
      const state = await appStorageSrv.getTutorialState();
      if (run !== generation || state?.nextStep === null || menuOpen.value) {
        return;
      }
      const index = state ? tutorialSteps.findIndex(step => step.id === state.nextStep) : 0;
      if (index < 0) {
        log.warn('Unknown tutorial step. Restarting the tutorial.');
      }
      showStep(Math.max(index, 0));
    } catch (err) {
      log.error('Could not start the tutorial. ', err);
    }
  }

  function repeat() {
    started = true;
    showStep(0);
  }

  return { active, current, menuOpen, settingsOpen, start, repeat, next, save, dismiss, cleanup };
});
