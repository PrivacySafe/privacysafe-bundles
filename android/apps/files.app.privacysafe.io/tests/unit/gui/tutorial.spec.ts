import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick } from 'vue';
import { useTutorialStore } from '@/store/tutorial.store';
import { useTutorialDriver } from '@/composables/useTutorialDriver';
import { tutorialSteps } from '@/data/tutorial';

const api = vi.hoisted(() => ({
  getTutorialState: vi.fn(),
  saveTutorialState: vi.fn(async () => {}),
}));
const tour = vi.hoisted(() => ({ setConfig: vi.fn(), highlight: vi.fn(), destroy: vi.fn() }));
vi.mock('@/services/services-provider', () => ({ appStorageSrv: api }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('driver.js', () => ({ driver: () => tour }));

describe('Storage tutorial', () => {
  let scope: ReturnType<typeof effectScope>;
  const target = { getClientRects: () => [1], matches: () => false, dataset: { mounted: 'true' } };
  const query = vi.fn();

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
    vi.stubGlobal('document', { querySelector: query.mockReturnValue(target) });
    vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }));
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    scope = effectScope();
    scope.run(useTutorialDriver);
  });

  afterEach(() => {
    scope.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the same overlay through all steps and closes on Done', async () => {
    const store = useTutorialStore();
    store.repeat();
    for (const { id } of tutorialSteps) {
      await nextTick();
      await vi.advanceTimersByTimeAsync(16);
      expect(api.saveTutorialState).toHaveBeenLastCalledWith({ nextStep: id });
      expect(tour.destroy).not.toHaveBeenCalled();
      const config = tour.setConfig.mock.lastCall![0];
      expect(config.overlayClickBehavior).toBe('none');
      expect(config.nextBtnText).toBe(id === 'repeat' ? 'tutorial.done' : 'tutorial.next');
      expect(tour.highlight.mock.lastCall![0].popover.description).toBe(
        'tutorial.' + (id === 'mount' ? 'unmount' : id),
      );
      config.onNextClick();
    }
    await nextTick();
    expect(tour.destroy).toHaveBeenCalledOnce();
    expect(api.saveTutorialState).toHaveBeenLastCalledWith({ nextStep: null });
  });

  it('skips consecutive unavailable controls and waits for a late target', async () => {
    const store = useTutorialStore();
    query.mockReturnValue(null);
    store.repeat();
    await nextTick();
    await vi.advanceTimersByTimeAsync(1150);
    expect(store.current?.id).toBe('local');
    expect(api.saveTutorialState).not.toHaveBeenCalled();
    query.mockReturnValue(target);
    await vi.advanceTimersByTimeAsync(16);
    expect(api.saveTutorialState).toHaveBeenCalledWith({ nextStep: 'local' });
  });

  it('does not mark an unavailable tour as completed', async () => {
    const store = useTutorialStore();
    query.mockReturnValue(null);
    store.repeat();
    await nextTick();
    await vi.advanceTimersByTimeAsync(7000);
    expect(store.active).toBe(false);
    expect(store.menuOpen).toBe(false);
    expect(api.saveTutorialState).not.toHaveBeenCalled();
  });

  it('cancels a pending dialog highlight when dismissed', async () => {
    const store = useTutorialStore();
    api.getTutorialState.mockResolvedValueOnce({ nextStep: 'userFolders' });
    await store.start();
    expect(store.settingsOpen).toBe(true);
    store.dismiss();
    await nextTick();
    await vi.advanceTimersByTimeAsync(600);
    expect(tour.highlight).not.toHaveBeenCalled();
    expect(store.settingsOpen).toBe(false);
  });
});
