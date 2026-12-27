/**
 * Shared route-phase semantic helpers (single source of truth for Deck, Drawer, Settings, HUD).
 */

export function phaseTone(phase) {
  if (phase === 'connected') {
    return 'ok';
  }
  if (phase === 'connecting') {
    return 'warn';
  }
  return 'err';
}

export function phaseBadgeClass(phase) {
  return `badge badge--${phaseTone(phase)}`;
}

export function phaseDotClass(phase) {
  return `status-dot status-dot--${phaseTone(phase)}`;
}

export function phaseBadgeLabel(phase) {
  if (phase === 'connected') {
    return 'Connected';
  }
  if (phase === 'connecting') {
    return 'Connecting';
  }
  return 'Blocked';
}

export function isActiveGlobalProfile(prof, routeGlobal) {
  if (!prof || !routeGlobal) {
    return false;
  }
  const phase = routeGlobal.phase || 'off';
  if (phase !== 'connected' && phase !== 'connecting') {
    return false;
  }
  if (routeGlobal.profileId) {
    return prof.id === routeGlobal.profileId;
  }
  return Boolean(routeGlobal.label && prof.label === routeGlobal.label);
}

export function formatGlobalSettingsStatus(routeGlobal) {
  const phase = routeGlobal?.phase || 'off';
  if (phase === 'connected') {
    const label = routeGlobal?.label || 'VPN';
    const exitPart = routeGlobal?.exitIp ? ` (${routeGlobal.exitIp})` : '';
    return {
      dotClass: phaseDotClass('connected'),
      text: `Global VPN Connected: ${label}${exitPart}`
    };
  }
  if (phase === 'connecting') {
    return {
      dotClass: phaseDotClass('connecting'),
      text: `Connecting: ${routeGlobal?.label || 'Route'}…`
    };
  }
  return {
    dotClass: phaseDotClass('off'),
    text: 'Global Route: Blocked (Fail-Closed)'
  };
}

export function formatHudRoute(status) {
  const phase = status?.routePhase || 'off';
  if (phase === 'connected') {
    const raw = status?.routeCountryHint || status?.routeLabel || 'Connected';
    const target = String(raw).replace(/\s*\(Connected\)\s*$/i, '').trim() || 'Connected';
    return {
      dotClass: phaseDotClass('connected'),
      text: `VPN: ${target}`,
      tooltip: status?.routeExitIp
        ? `Exit IP: ${status.routeExitIp} — Click to open Network Route Drawer`
        : 'Click to open Network Route Drawer'
    };
  }
  if (phase === 'connecting') {
    return {
      dotClass: phaseDotClass('connecting'),
      text: 'Route: Connecting…',
      tooltip: 'Connecting route — Click to open Network Route Drawer'
    };
  }
  return {
    dotClass: phaseDotClass('off'),
    text: 'Route: Blocked',
    tooltip: 'Fail-closed blocked — Click to open Network Route Drawer'
  };
}
