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
import { ActiveProxy, Socks5Config, TorConfig } from '@/common/types';

export function normalizeHostname(hostname: string): string {
  const trimmed = hostname.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function isSupported(): boolean {
  const dnsAndIP = w3n.system?.networks?.dnsAndIP;
  return (
    typeof dnsAndIP?.currentProxy === 'function' &&
    typeof dnsAndIP?.setCurrentProxy === 'function' &&
    typeof dnsAndIP?.testProxySetup === 'function'
  );
}

export async function getActive(): Promise<ActiveProxy> {
  const currentProxy = await w3n.system?.networks?.dnsAndIP?.currentProxy?.();

  if (currentProxy === 'tor') {
    const currentTorProxy = await w3n.system?.networks?.onion?.currentSetup?.();

    return {
      type: 'tor',
      port: currentTorProxy?.localhostPort ? Number(currentTorProxy.localhostPort) : undefined,
    };
  }

  if (currentProxy) {
    return {
      type: 'socks5',
      hostname: normalizeHostname(currentProxy.hostname),
      port: Number(currentProxy.port),
    };
  }

  return { type: 'none' };
}

export async function applySocks5(setupValue: Socks5Config): Promise<void> {
  const dnsAndIP = w3n.system?.networks?.dnsAndIP;
  if (typeof dnsAndIP?.setCurrentProxy !== 'function') {
    throw new Error('System network settings are unavailable');
  }

  await dnsAndIP.setCurrentProxy({
    type: 'socks5',
    hostname: normalizeHostname(setupValue.hostname),
    port: Number(setupValue.port),
  });
}

export async function applyTor(setupValue: TorConfig): Promise<void> {
  const onion = w3n.system?.networks?.onion;
  const dnsAndIP = w3n.system?.networks?.dnsAndIP;

  if (typeof onion?.setTorProxy !== 'function') {
    throw new Error('Error: setTorProxy is unavailable.');
  }
  if (typeof dnsAndIP?.setCurrentProxy !== 'function') {
    throw new Error('Error: setCurrentProxy is unavailable.');
  }

  const previousTorConfig = typeof onion.currentSetup === 'function' ? await onion.currentSetup() : null;

  await onion.setTorProxy({
    localhostPort: Number(setupValue.port),
  });

  try {
    await dnsAndIP.setCurrentProxy('tor');
  } catch (error) {
    if (previousTorConfig) {
      try {
        await onion.setTorProxy(previousTorConfig);
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'Failed to set Tor as current proxy and to roll back Tor setup',
          { cause: rollbackError },
        );
      }
    }
    // If there was no previous setup, the platform has no API to unset the
    // onion port. The changed localhostPort stays on the platform, and the
    // failure is reported to the caller.
    throw error;
  }
}

export async function applyNone(): Promise<void> {
  const dnsAndIP = w3n.system?.networks?.dnsAndIP;
  if (typeof dnsAndIP?.setCurrentProxy !== 'function') {
    throw new Error('System network settings are unavailable');
  }

  await dnsAndIP.setCurrentProxy(undefined);
}

export async function testSocks5(setupValue: Socks5Config): Promise<boolean> {
  const result = await w3n.system?.networks?.dnsAndIP?.testProxySetup({
    type: 'socks5',
    hostname: normalizeHostname(setupValue.hostname),
    port: Number(setupValue.port),
  });

  return result ?? false;
}

export async function testTor(setupValue: TorConfig): Promise<boolean> {
  const result = await w3n.system?.networks?.onion?.testConnection({
    localhostPort: Number(setupValue.port),
  });

  return result ?? false;
}
