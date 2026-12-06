// Floating HUD scene & look-effect dropdown pickers (with dev live-effect swap support).
import { SCENE_VARIANTS, type SceneVariant } from '../scene/params';
import { EFFECT_NAMES } from '../look/layer';
import { effectUrl, showEffects } from '../look/hot';

export function attachSceneAndEffectPickers(
  parent: HTMLElement,
  sceneVariant: SceneVariant,
  effectNames: string[]
): void {
  const makePicker = (
    label: string,
    param: string,
    options: Array<{ value: string; name: string }>,
    current: string
  ) => {
    const picker = document.createElement('label');
    picker.className = 'scene-select';
    const select = document.createElement('select');
    select.setAttribute('aria-label', label);
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.name;
      select.appendChild(opt);
    }
    select.value = current;
    select.addEventListener('change', () => {
      if (import.meta.hot && param === 'effect') {
        const names = select.value.split(',').filter(Boolean);
        void showEffects(names).then(({ unwatched }) => {
          if (unwatched.length === 0) return;
          console.info(`[look] no live swap for ${unwatched.join(', ')}: reloading`);
          window.location.assign(effectUrl(names));
        });
        return;
      }
      const params = new URLSearchParams(window.location.search);
      if (select.value === options[0].value) params.delete(param);
      else params.set(param, select.value);
      const query = params.toString();
      window.location.assign(`${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    });
    if (import.meta.hot && param === 'effect') {
      window.addEventListener('look:effects', (e) => {
        const value = (e as CustomEvent<string[]>).detail.join(',');
        if (![...select.options].some((o) => o.value === value)) {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = value.split(',').join(' + ');
          select.appendChild(opt);
        }
        select.value = value;
      });
    }
    picker.appendChild(select);
    picker.insertAdjacentHTML(
      'beforeend',
      '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>'
    );
    parent.appendChild(picker);
  };

  const scenes = SCENE_VARIANTS.map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) }));
  makePicker('Scene', 'scene', scenes, sceneVariant);
  if (EFFECT_NAMES.length > 0) {
    const current = effectNames.join(',');
    const effects = [{ value: '', name: 'Default look' }, ...EFFECT_NAMES.map((n) => ({ value: n, name: n }))];
    if (current && !EFFECT_NAMES.includes(current)) effects.push({ value: current, name: effectNames.join(' + ') });
    makePicker('Effect', 'effect', effects, current);
  }
}
