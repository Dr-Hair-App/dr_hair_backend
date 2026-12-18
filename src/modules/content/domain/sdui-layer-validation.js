import { BadRequestError } from '../../../shared/errors/index.js';

const textIds = ['title', 'subtitle', 'badge', 'message', 'cta', 'extra1', 'extra2', 'extra3'];
const extraIds = ['extra1', 'extra2', 'extra3'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeImage = (value) => {
  if (typeof value !== 'string' || /[\\\u0000-\u0020\u007f]/.test(value)) return false;
  if (value.startsWith('/') && !value.startsWith('//')) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
};

// These fields are optional so existing published layouts remain valid.
export function validateSduiLayers(metadata, path) {
  const invalid = (field) => { throw new BadRequestError(`${path}.${field} is invalid.`); };
  const range = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
  if (metadata.typography !== undefined) {
    if (!isObject(metadata.typography)) invalid('typography');
    const bounds = { size: [10, 48], lineHeight: [1, 2.5], letterSpacing: [-2, 8], opacity: [0, 100],
      rotation: [-180, 180], width: [20, 100], offsetX: [-100, 100], offsetY: [-100, 100] };
    for (const [id, style] of Object.entries(metadata.typography)) {
      if (!textIds.includes(id) || !isObject(style)) invalid(`typography.${id}`);
      for (const [field, [min, max]] of Object.entries(bounds)) {
        if (style[field] !== undefined && !range(style[field], min, max)) invalid(`typography.${id}.${field}`);
      }
      for (const [field, options] of Object.entries({ weight: [400, 500, 600, 700, 800], family: ['system', 'serif', 'monospace'], align: ['left', 'center', 'right'] })) {
        if (style[field] !== undefined && !options.includes(style[field])) invalid(`typography.${id}.${field}`);
      }
      if (style.italic !== undefined && typeof style.italic !== 'boolean') invalid(`typography.${id}.italic`);
    }
  }
  if (metadata.sheetHeightPercent !== undefined && !range(metadata.sheetHeightPercent, 20, 90)) invalid('sheetHeightPercent');
  if (metadata.layerOrder !== undefined) {
    const allowed = ['image', 'title', 'subtitle', 'message', 'cta', ...extraIds];
    if (!Array.isArray(metadata.layerOrder) || metadata.layerOrder.some((id) => !allowed.includes(id)) ||
      new Set(metadata.layerOrder).size !== metadata.layerOrder.length) invalid('layerOrder');
  }
  if (metadata.extraLayers !== undefined) {
    if (!isObject(metadata.extraLayers)) invalid('extraLayers');
    for (const [id, layer] of Object.entries(metadata.extraLayers)) {
      if (!extraIds.includes(id) || !isObject(layer) || !['text', 'image'].includes(layer.kind)) invalid(`extraLayers.${id}`);
      if (layer.visible !== undefined && typeof layer.visible !== 'boolean') invalid(`extraLayers.${id}.visible`);
      if (layer.text !== undefined && (typeof layer.text !== 'string' || layer.text.length > 200)) invalid(`extraLayers.${id}.text`);
      if (layer.color !== undefined && !/^#[0-9a-f]{6}$/i.test(String(layer.color))) invalid(`extraLayers.${id}.color`);
      if (layer.kind === 'image' && layer.visible !== false && !safeImage(layer.src)) invalid(`extraLayers.${id}.src`);
    }
  }
}
