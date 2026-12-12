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
   * The tile of a participant who has no media yet: who it is, and what is
   * happening on the way to them.
   *
   * Before this tile such a participant existed only as a line in a banner, so
   * a call being set up looked like an empty window with a caption. A tile per
   * person shows from the first second who the call is waiting for.
   */
  import { Ui3nButton, Ui3nIcon, Ui3nProgressCircular } from '@v1nt1248/3nclient-lib';
  import VideoPlaceholder from '@video/common/components/video-placeholder.vue';
  import HostBadge from '@video/common/components/host-badge.vue';
  import SetupSteps from '@video/common/components/setup-steps.vue';
  import type { SetupView } from '@video/common/utils/setup-progress';

  defineProps<{
    peerName: string;
    /** The participant's status in words; shown when there are no steps. */
    statusText: string;
    /** The answer is in, or will never come: nothing is in progress any more. */
    settled: boolean;
    /** Steps of this window's own connection to the participant, if it has one. */
    setupView?: SetupView;
    isHost?: boolean;
    size?: 'normal' | 'small';
  }>();

  const emits = defineEmits<{
    (event: 'details'): void;
  }>();
</script>

<template>
  <div :class="[$style.peerPlaceholder, size === 'small' && $style.small]">
    <video-placeholder
      :user-name="peerName"
      :width="size === 'small' ? 72 : 144"
    />

    <!--
      Over the avatar, not under it: the text comes and goes and changes length
      as the connection moves on, and laid out in the flow it pushed the avatar
      and the name around each time. The tile is darkened under it so the text
      reads whatever the avatar's colour, and scrolls when the tile is too small
      for all of it.
    -->
    <div :class="$style.overlay">
      <div :class="$style.overlayContent">
        <setup-steps
          v-if="setupView && !settled"
          :view="setupView"
          :peer-name="peerName"
          :compact="size === 'small'"
          shaded
        />

        <div
          v-else
          :class="$style.status"
        >
          <ui3n-icon
            v-if="settled"
            icon="round-warning"
            color="var(--white-100)"
            :width="14"
            :height="14"
          />
          <ui3n-progress-circular
            v-else
            indeterminate
            size="14"
            width="2"
            color="var(--white-100)"
          />
          <span>{{ statusText }}</span>
        </div>
      </div>
    </div>

    <host-badge
      v-if="isHost"
      :size="size"
    />

    <ui3n-button
      v-if="size !== 'small'"
      :class="$style.details"
      type="icon"
      size="small"
      color="transparent"
      icon="round-info"
      icon-color="var(--white-100)"
      icon-size="16"
      @click.stop.prevent="() => emits('details')"
    />
  </div>
</template>

<style lang="scss" module>
  .peerPlaceholder {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    justify-content: center;
    align-items: center;
    overflow: hidden;
    background-color: var(--color-bg-control-secondary-default);
    border-radius: var(--spacing-s);
  }

  .overlay {
    position: absolute;
    inset: 0;
    display: flex;
    padding: var(--spacing-m);
    overflow-y: auto;
    border-radius: inherit;
    // Two layers of the same translucent black: one alone leaves light text
    // unreadable over a pale avatar.
    background:
      linear-gradient(var(--black-48), var(--black-48)),
      var(--black-24);
    backdrop-filter: blur(2px);
  }

  // `margin: auto` rather than centering on the flex container: content taller
  // than the tile then starts at the top and scrolls, instead of being centred
  // with its beginning out of reach above the scroll area.
  .overlayContent {
    margin: auto;
    max-width: 100%;
    display: flex;
    justify-content: center;
  }

  .small .overlay {
    padding: var(--spacing-xs);
  }

  .status {
    display: flex;
    justify-content: center;
    align-items: center;
    column-gap: var(--spacing-s);
    max-width: 100%;
    font-size: var(--font-12);
    font-weight: 500;
    line-height: 1.3;
    text-align: center;
    color: var(--white-100);
  }

  .small .status {
    font-size: var(--font-10);
    column-gap: var(--spacing-xs);
  }

  .details {
    position: absolute;
    left: var(--spacing-xs);
    bottom: var(--spacing-xs);
  }
</style>
