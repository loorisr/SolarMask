# SolarMask

A web app that turns photos taken from a window into a solar mask: which parts of the sky are
visible, when the sun gets in, and what blocks it. It runs entirely in the browser, with no build
step and no server. Photos are never uploaded.

## Use it

1. Take photos of the view, either with the in-app camera (it records compass and tilt) or with the
   phone's own camera. Overlap several shots, or use a panorama, to cover the whole window.
2. Check the alignment. The horizon line and the vertical grid lines should fit the picture.
   Fix the heading with a landmark on the map or with the sun, because phone compasses are often off by
   10° near a window frame.
3. Correct the detected sky with the brush if needed.
4. Read the result: direct sun for any day, the mask diagram, the year map and monthly averages.
   Export as PNG, CSV or a PVGIS horizon file.

## What is read from the photo

| Value | Source | When it is missing |
|---|---|---|
| Position | EXIF GPS | device location, map, or typed |
| Heading (yaw) | EXIF `GPSImgDirection`, corrected for magnetic declination (WMM2025) when it is magnetic; `GPano` in panoramas | landmark, sun, or typed |
| Tilt (pitch, roll) | iPhone gravity vector (Apple maker note), EXIF `CameraElevationAngle`, `GPano` pose | estimated from vertical edges in the picture, or two traced edges |
| Field of view | EXIF 35 mm equivalent focal length, `GPano` crop size | typical phone lens, adjustable |
| Time | EXIF, or the file name (`PXL_…`, `IMG_…`) | typed when it is needed |

Browsers and messaging apps often remove this data. On Android, pick the photo through Files instead of the
gallery. On iPhone, turn on Location under Options in the photo picker.

## Publish with GitHub Pages

In the repository, open **Settings → Pages**, choose **Deploy from a branch**, select the branch and the
`/ (root)` folder, and save. The camera and the sensors need HTTPS, which GitHub Pages provides.

## Develop

```sh
python3 -m http.server 8000        # then open http://localhost:8000
node --test "tests/*.test.mjs"     # Node 20 or later, no dependencies
```

| File | Role |
|---|---|
| `js/solar.js` | sun position |
| `js/geomag.js` | magnetic declination |
| `js/camera.js` | pixels ↔ directions, alignment maths |
| `js/exif.js`, `js/sensors.js` | camera pose from metadata and from live sensors |
| `js/level.js` | tilt from vertical edges |
| `js/sky.js` | sky detection |
| `js/mask.js` | mask grid, sun hours, horizon |
| `js/charts.js`, `js/stage.js`, `js/live.js`, `js/map.js`, `js/export.js`, `js/app.js` | interface |

The sun position is tested against NREL SPA values, the declination against the official WMM2025 test
values, and the whole chain against a synthetic street whose mask is known exactly.

## Limits

- The mask holds for the spot where the camera was. Close obstacles shift when you move.
- Glass roofs and bare trees are either sky or obstacle, there is nothing in between.
- Hours are for a clear sky. Clouds are not modelled.

Bundled: [Leaflet](https://leafletjs.com) (BSD-2-Clause) and the [B612](https://b612-font.com) typeface
(OFL-1.1). Map data © OpenStreetMap contributors.
