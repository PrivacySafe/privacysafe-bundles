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
import { makeLogger } from '@shared/logger';

const log = makeLogger('JSONParse');

export function JSONSafetyParse<T>(data: string | null, defaultValue?: T): T {
  try {
    return data ? JSON.parse(data) : defaultValue || {} as T;
  } catch (e) {
    log.error('JSON parsing error, reverting to default. ', e);
    return defaultValue ?? {} as T;
  }
}
