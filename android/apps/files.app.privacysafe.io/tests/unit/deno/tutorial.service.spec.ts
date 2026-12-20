import { describe, expect, it, vi } from 'vitest';
import { tutorialService } from '../../../src_deno/services/tutorial.service.ts';

function setup(content: string | undefined) {
  const fs = {
    checkFilePresence: async () => content !== undefined,
    readTxtFile: vi.fn(async () => content),
    writeJSONFile: vi.fn(),
  };
  return { fs, service: tutorialService(fs as unknown as web3n.files.WritableFS) };
}

describe('tutorial progress', () => {
  it.each([undefined, '{', 'null', '{}', '{"nextStep":42}'])(
    'recovers from missing or invalid data (%s)',
    async content => {
      const { service, fs } = setup(content);
      expect(await service.getTutorialState()).toBeUndefined();
      expect(fs.writeJSONFile).not.toHaveBeenCalled();
    },
  );

  it.each(['settings', null])('preserves a valid nextStep (%s)', async nextStep => {
    const { service } = setup(JSON.stringify({ nextStep }));
    expect(await service.getTutorialState()).toEqual({ nextStep });
  });

  it('keeps read failures distinct from a first launch', async () => {
    const { service, fs } = setup('{}');
    fs.readTxtFile.mockRejectedValueOnce(new Error('unavailable'));
    await expect(service.getTutorialState()).rejects.toThrow('unavailable');
    expect(fs.writeJSONFile).not.toHaveBeenCalled();
  });
});
