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
import { onScopeDispose, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { driver } from 'driver.js';
import { tutorialSteps } from '@/data/tutorial';
import { useTutorialStore } from '@/store/tutorial.store';
import { makeLogger } from '@shared/utils/logger';

const log = makeLogger('TutorialDriver');
const TARGET_TIMEOUT = 500;

export function useTutorialDriver() {
  const { t } = useI18n();
  const tutorial = useTutorialStore();
  const tour = driver();
  onScopeDispose(() => tour.destroy());

  watch(
    () => tutorial.current,
    (step, _, onCleanup) => {
      if (!step) {
        tour.destroy();
        return;
      }
      const { id, side } = step;
      const last = step === tutorialSteps[tutorialSteps.length - 1];
      const glow = 'glow' in step ? step.glow : undefined;
      const deadline = performance.now() + TARGET_TIMEOUT;
      let frame: number;
      onCleanup(() => cancelAnimationFrame(frame));

      // A resumed menu or dialog can take several frames to become visible.
      function render() {
        try {
          const target = document.querySelector<HTMLElement>(`[data-tutorial="${id}"]`);
          if (
            !target?.getClientRects().length ||
            target.matches(':disabled') ||
            getComputedStyle(target).visibility === 'hidden'
          ) {
            if (performance.now() < deadline) {
              frame = requestAnimationFrame(render);
            } else if (last) {
              // A missing final target is not an explicit dismissal.
              tutorial.cleanup();
            } else {
              tutorial.next();
            }
            return;
          }
          const text = id === 'mount' && target.dataset.mounted === 'true' ? 'unmount' : id;
          tour.setConfig({
            stagePadding: glow?.padding ?? 5,
            stageRadius: glow?.radius ?? (id === 'menu' ? target.offsetWidth / 2 + 5 : 4),
            popoverClass: glow ? 'tutorial-glow' : undefined,
            onPopoverPositioned: ({ wrapper }) => {
              if (!glow) {
                return;
              }
              // Driver repositions the popover on scroll and resize, outside the sidebar's clipping area.
              const { top, left, width, height } = target.getBoundingClientRect();
              const { padding, radius } = glow;
              wrapper.style.setProperty('--glow-top', `${top - padding}px`);
              wrapper.style.setProperty('--glow-left', `${left - padding}px`);
              wrapper.style.setProperty('--glow-width', `${width + 2 * padding}px`);
              wrapper.style.setProperty('--glow-height', `${height + 2 * padding}px`);
              wrapper.style.setProperty('--glow-radius', `${radius}px`);
            },
            disableActiveInteraction: true,
            overlayOpacity: 0.5,
            closeBtnLabel: t('tutorial.close'),
            nextBtnText: t(last ? 'tutorial.done' : 'tutorial.next'),
            overlayClickBehavior: 'none',
            onDestroyStarted: tutorial.dismiss,
            onNextClick: () => {
              if (tutorial.current === step) {
                tutorial.next();
              }
            },
          });
          tour.highlight({
            element: target,
            popover: {
              description: t(`tutorial.${text}`),
              showButtons: ['next', 'close'],
              side,
              align: 'start',
            },
          });
          tutorial.save(id);
        } catch (err) {
          tutorial.cleanup();
          log.error('Could not display the tutorial. ', err);
        }
      }

      frame = requestAnimationFrame(render);
    },
    { flush: 'post' },
  );
}
