// Full-screen camera: shows the direction grid over the video and records the pose with each shot.

import { hfovFrom35mm } from './camera.js';
import { PoseTracker } from './sensors.js';
import { drawGrid, drawSun } from './stage.js';
import { compass, prepare } from './charts.js';

const $ = (id) => document.getElementById(id);
const KEY = 'solarmask.live-focal';

/** Must be called from a click. Calls onShot({canvas, pose, hfov, takenAt}) for every photo. */
export async function openLive({ onShot, correction, place, day }) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser gives no access to the camera. Choose photos instead.');
  // iOS asks for motion access, and only during the click itself.
  const motion = typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission
    ? DeviceOrientationEvent.requestPermission().catch(() => 'denied') : Promise.resolve('granted');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 } },
    });
  } catch (e) {
    throw new Error(e.name === 'NotAllowedError'
      ? 'Camera access was refused. Allow it in the browser settings, or choose photos instead.'
      : 'No camera could be opened. Choose photos instead.');
  }
  const allowed = (await motion) === 'granted';

  const dialog = $('live'), video = $('live-video'), overlay = $('live-overlay'), slider = $('live-fov');
  const tracker = new PoseTracker();
  const angle = () => screen.orientation?.angle ?? window.orientation ?? 0;
  let absolute = false, shots = 0, running = true;
  const listen = (e) => {
    if (e.type === 'deviceorientationabsolute') absolute = true;
    else if (absolute) return; // Android sends both; keep the one tied to the compass
    tracker.add(e, angle());
  };
  addEventListener('deviceorientationabsolute', listen);
  addEventListener('deviceorientation', listen);

  video.srcObject = stream;
  dialog.showModal();
  await video.play().catch(() => {});

  let focal = 27;
  try { focal = Number(localStorage.getItem(KEY)) || focal; } catch { /* storage blocked */ }
  const hfov = () => hfovFrom35mm(focal, video.videoWidth || 4, video.videoHeight || 3);
  slider.value = hfovFrom35mm(focal, 4, 3); // the slider is the angle along the long side
  const onSlide = () => {
    focal = (34.613 / 2) / Math.tan((slider.value * Math.PI) / 360);
    try { localStorage.setItem(KEY, focal); } catch { /* storage blocked */ }
  };
  slider.addEventListener('input', onSlide);
  $('live-count').textContent = '';

  const truePose = () => {
    const p = tracker.pose();
    return p && { ...p, magnetic: p.yaw, yaw: p.yaw == null ? null : p.yaw + correction() };
  };

  const frame = () => {
    if (!running) return;
    const { ctx, w, h } = prepare(overlay);
    const vw = video.videoWidth, vh = video.videoHeight, pose = truePose();
    if (vw && pose) {
      const k = Math.min(w / vw, h / vh), dw = vw * k, dh = vh * k;
      ctx.translate((w - dw) / 2, (h - dh) / 2);
      ctx.beginPath(); ctx.rect(0, 0, dw, dh); ctx.clip();
      const lens = { type: 'flat', hfov: hfov() }, view = { ...pose, yaw: pose.yaw ?? 0 };
      drawGrid(ctx, dw, dh, view, lens);
      if (place && pose.yaw != null) drawSun(ctx, dw, dh, view, lens, place, day);
    }
    $('live-status').textContent = !pose
      ? (allowed ? 'Waiting for the motion sensors. Without them, set heading and tilt by hand afterwards.'
        : 'Motion access was refused, so heading and tilt will have to be set by hand.')
      : `${pose.yaw == null ? 'No compass' : `${compass(pose.yaw)} ${Math.round(pose.yaw) % 360}°`}   ${pose.pitch >= 0 ? 'up' : 'down'} ${Math.abs(pose.pitch).toFixed(0)}°`
        + (tracker.accuracy > 15 ? '\nWeak compass: move the phone in a figure of eight.' : '')
        + (shots ? '' : '\nTurn slowly. If the grid drifts against the view, adjust the field of view.');
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  const shoot = () => {
    if (!video.videoWidth) return;
    const pose = truePose();
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    onShot({ canvas, pose, hfov: hfov(), takenAt: new Date() });
    shots++;
    $('live-count').textContent = shots === 1 ? '1 photo' : `${shots} photos`;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) video.animate([{ opacity: 0.2 }, { opacity: 1 }], 250);
  };
  const close = () => dialog.close();
  $('live-shoot').addEventListener('click', shoot);
  $('live-close').addEventListener('click', close);
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  running = false;
  $('live-shoot').removeEventListener('click', shoot);
  $('live-close').removeEventListener('click', close);
  slider.removeEventListener('input', onSlide);
  removeEventListener('deviceorientationabsolute', listen);
  removeEventListener('deviceorientation', listen);
  stream.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  return shots;
}
