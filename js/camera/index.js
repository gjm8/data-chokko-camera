// 撮る部分の共通の形（仕様書_製品.md 6-5）。①では Web のカメラだけ。②で Android 本来のカメラを足す
import { createWebCamera } from './web.js';

export function createCamera() {
  return createWebCamera();
}
