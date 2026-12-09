// 撮る部分の共通の形（仕様書_製品.md 6-5）。Web は Web のカメラ、Android アプリはスマホ本来のカメラ
import { isApp } from '../platform.js';
import { createWebCamera } from './web.js';
import { createNativeCamera } from './native.js';

export function createCamera() {
  return isApp ? createNativeCamera() : createWebCamera();
}
