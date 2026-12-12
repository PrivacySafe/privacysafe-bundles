<!--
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
-->
<script lang="ts" setup>
  /**
   * The steps of one connection being set up: which are behind, which one is
   * being worked on and for how long, and - once that is longer than the step
   * normally takes - that it is, and what happens next.
   *
   * Renders a SetupView and nothing else: every number here was computed from
   * real events in setup-progress.ts. The spinner is the only thing that moves
   * on its own, and it sits next to a clock that does not lie.
   */
  import { computed } from 'vue';
  import { useI18n } from 'vue-i18n';
  import { Ui3nIcon, Ui3nProgressCircular } from '@v1nt1248/3nclient-lib';
  import {
    formatClock,
    STEP_TYPICAL_MS,
    type SetupStepId,
    type SetupView,
  } from '@video/common/utils/setup-progress';

  const props = defineProps<{
    view: SetupView;
    peerName: string;
    /** Only the active step and its hints: for tiles too small for the list. */
    compact?: boolean;
    /**
     * Drawn over a darkened tile rather than on the theme's own background:
     * light text whatever the theme, since the shade is dark in all of them.
     */
    shaded?: boolean;
  }>();

  const { t } = useI18n();

  const shownSteps = computed(() =>
    props.compact ? props.view.steps.filter(step => step.state === 'active') : props.view.steps,
  );

  function labelOf(id: SetupStepId, state: 'done' | 'active' | 'pending'): string {
    return state === 'active'
      ? t(`call.setup.active.${id}`, { user: props.peerName })
      : t(`call.setup.label.${id}`, { user: props.peerName });
  }

  /** Steps during which a re-send is what the user is waiting for. */
  const STEPS_WITH_RESEND: ReadonlySet<SetupStepId> = new Set([
    'negotiate', 'request', 'reply', 'route',
  ]);

  const hints = computed<string[]>(() => {
    const { view } = props;
    const lines: string[] = [];

    if (view.overdue) {
      lines.push(t('call.setup.hint.overdue', { time: formatClock(view.quietMs) }));
    } else if (view.checks) {
      lines.push(t('call.setup.hint.checks', { count: view.checks.total }));
    } else if (view.reconnectAttempt > 0) {
      lines.push(t('call.setup.hint.reconnect_attempt', { attempt: view.reconnectAttempt }));
    } else if (Number.isFinite(STEP_TYPICAL_MS[view.activeId])) {
      lines.push(t('call.setup.hint.typical', {
        seconds: Math.round(STEP_TYPICAL_MS[view.activeId] / 1000),
      }));
    }

    // A re-send is scheduled the moment a message goes out, as a safety net.
    // Announcing it then would read as "it already failed"; it becomes worth
    // saying only once the wait is longer than it should have been.
    if (view.next && view.overdue && STEPS_WITH_RESEND.has(view.activeId)) {
      const time = formatClock(view.next.inMs);
      lines.push(
        (view.next.attempt && view.next.of)
          ? t('call.setup.hint.resend_numbered', {
              time, attempt: view.next.attempt, of: view.next.of,
            })
          : t('call.setup.hint.resend', { time }),
      );
    }
    return lines;
  });
</script>

<template>
  <div :class="[$style.setupSteps, compact && $style.compact, shaded && $style.shaded]">
    <div
      v-for="step in shownSteps"
      :key="step.id"
      :class="[$style.step, $style[step.state]]"
    >
      <span :class="$style.mark">
        <ui3n-progress-circular
          v-if="step.state === 'active'"
          indeterminate
          size="14"
          width="2"
          :color="shaded ? 'var(--white-100)' : undefined"
        />
        <ui3n-icon
          v-else-if="step.state === 'done'"
          icon="round-check"
          :color="shaded ? 'var(--white-100)' : 'var(--success-content-default)'"
          :width="14"
          :height="14"
        />
        <span
          v-else
          :class="$style.dot"
        />
      </span>

      <span :class="$style.label">{{ labelOf(step.id, step.state) }}</span>

      <span
        v-if="step.state === 'active'"
        :class="$style.clock"
      >
        {{ formatClock(view.elapsedMs) }}
      </span>
    </div>

    <div
      v-for="line in hints"
      :key="line"
      :class="[$style.hint, view.overdue && $style.hintOverdue]"
    >
      {{ line }}
    </div>
  </div>
</template>

<style lang="scss" module>
  .setupSteps {
    --setup-steps-text: var(--color-text-control-primary-default);
    --setup-steps-muted: var(--color-text-control-primary-disabled);
    --setup-steps-overdue: var(--warning-content-default);

    display: flex;
    flex-direction: column;
    row-gap: var(--spacing-xs);
    width: 100%;
    max-width: 280px;
    font-size: var(--font-12);
    line-height: 1.3;
    color: var(--setup-steps-text);

    &.shaded {
      --setup-steps-text: var(--white-100);
      --setup-steps-muted: color-mix(in oklch, var(--white-100) 70%, transparent);
      --setup-steps-overdue: var(--white-100);
    }

    &.compact {
      max-width: 100%;
      font-size: var(--font-10);
    }
  }

  .step {
    display: flex;
    align-items: center;
    column-gap: var(--spacing-s);
    min-height: 16px;
  }

  .mark {
    flex: 0 0 14px;
    width: 14px;
    height: 14px;
    display: flex;
    justify-content: center;
    align-items: center;
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background-color: var(--setup-steps-muted);
  }

  .label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .active .label {
    font-weight: 600;
  }

  .pending .label {
    color: var(--setup-steps-muted);
  }

  .clock {
    flex: 0 0 auto;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }

  .hint {
    padding-left: calc(14px + var(--spacing-s));
    font-size: var(--font-10);
    color: var(--setup-steps-muted);
  }

  .hintOverdue {
    color: var(--setup-steps-overdue);
    font-weight: 600;
  }

  .compact .hint {
    padding-left: 0;
    text-align: center;
  }
</style>
