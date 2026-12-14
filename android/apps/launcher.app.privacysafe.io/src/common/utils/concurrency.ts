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

/**
 * Runs the given function over all items, keeping at most `limit` calls in
 * flight. A failing call doesn't stop the others: all items are processed, and
 * then the first error, if any, is thrown.
 * @param items to process
 * @param limit maximum number of calls running at the same time
 * @param fn function to call with each item
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const errors: unknown[] = [];
  let nextInd = 0;

  async function worker(): Promise<void> {
    while (nextInd < items.length) {
      const item = items[nextInd];
      nextInd += 1;
      try {
        await fn(item);
      } catch (err) {
        errors.push(err);
      }
    }
  }

  const numOfWorkers = Math.max(1, Math.min(Math.floor(limit), items.length));
  const workers: Promise<void>[] = [];
  for (let i = 0; i < numOfWorkers; i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);

  if (errors.length > 0) {
    throw errors[0];
  }
}
