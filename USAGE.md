# Usage & Configuration

This module provides the `gpx-map` shortcode for Hugo. It allows you to embed interactive GPX maps into your posts and pages with ease. You can configure settings globally in your site configuration or individually per shortcode.

## 🟢 Basic Usage

To display a single GPX file, simply provide the path or filename. The module automatically resolves files in the following priority:
1. **Page Bundle Resource**: A file in the same folder as the current page (e.g., `file="track.gpx"`). This supports multilingual setups.
2. **Global Asset**: A file located in `assets/`.
3. **Static File / URL**: A file in `static/` (e.g., `file="/gpx/track.gpx"`) or a full external URL. Plain relative paths such as `file="track.gpx"` are resolved against the site `baseURL`; paths starting with `/`, `./` or `../` are used verbatim.

### Single Route

```go
{{< gpx-map file="/gpx/hike-alps.gpx" >}}
```

### Multiple Routes

You can load up to 100 files simultaneously. The list is automatically sorted based on the parameter order (`file` -> `file2` -> `file3`...), ensuring the list order stays consistent regardless of download speed.

```go
{{< gpx-map 
    file="/gpx/day1.gpx" 
    file2="/gpx/day2.gpx" 
    file3="/gpx/day3.gpx" 
>}}
```

## ⚓ Marine Navigation

The module supports **Nautical Miles (M)** and **OpenSeaMap**.

### How it works
1.  **Marine Mode**: Use `show-seamarks="true"` to switch the **OpenSeaMap** seamarks on, replace the "Standard" base map with a calm chart look (light grey land with pale green woods, white water, thin blue coastline, quiet labels; Topographic and Satellite stay available, pages without marine mode keep OSM), and add the layers "Harbors" (optional) and "Sea depth profile" (on by default, `depth-shading="false"` starts without it) (German: "Häfen", "Meeresprofil"; depth shading: EMODnet Bathymetry DTM 2024 for European seas, GEBCO 2021 as global fallback where EMODnet has no data; EMODnet appears from zoom level 7 and uses the GEBCO depth bands below 25 m, so both look alike, and in shallow water the steps of chart apps such as Orca: 0–2, 2–4, 4–6 and 6–10 m in blues that get lighter with depth, white beyond 10 m, with a thin contour line at each step; drying flats such as the Wadden Sea in olive green; beyond zoom 12 the zoom-12 depth tiles are enlarged (the data grid is ~115 m), which saves server requests; land, including polders and marshes below sea level, stays uncoloured thanks to a land mask from Esri's Light Gray Canvas tiles; below zoom 7 GEBCO alone) to the map controls. In this mode distances default to **nautical miles (M)**, the chart under the map always shows a **speed profile** instead of the elevation profile (no chart if the file has no timestamps), and the gain/loss figures (↗/↘) are hidden; set `units="km"` or `elevation-info="true"` to override those two, and `speed-profile="false"` to start without the speed profile.
2.  **Toggle Switch**: Use `show-unit-toggle="true"` to display a button for switching between **km** and **M**.
3.  **Units**: Use `units="M"` (nautical miles, capital M) or `units="km"` to set the start unit for any map. The former value `units="nm"` still works.
4.  **Speed**: If the GPX file has timestamps, each route shows its average and maximum speed (⛵ Ø … · max …) in **kn** when the map shows M, otherwise in **km/h**; the summary shows them for all visible routes. The average only counts time under way (≥ 1 kn, as in GPS speedsailing rules), so time in harbour or at anchor does not lower it. The maximum is the **fastest nautical mile** (shown as "max … (1 M)"); tracks shorter than 1 M use the fastest 5 minutes instead. Long windows like these suit sailing boats and loggers that record every 15–30 s, where a short window would be set by GPS noise. Steps without timestamps, gaps over 30 minutes and implausible jumps (more than 3× the typical speed) are ignored. Without timestamps no speed is shown.

### Configuration
Ensure your `gpx` config in `hugo.toml` includes the tile providers.

-----

## 🌍 Global Configuration

You can define default settings for **all** maps across your site in your main configuration file (`hugo.toml`). These values will be used unless overridden by a specific shortcode parameter.

### TOML Example (`hugo.toml`)

```toml
[params.gpx]
  # --- Map Provider (Tile Layers) ---
  # Default active layer. Options: "osm", "topo", "satellite"
  defaultLayer = "topo"

  # Override URLs (optional, e.g. for API keys)
  osmUrl = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
  osmAttr = "© OpenStreetMap"
  topoUrl = "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png"
  topoAttr = "© OpenTopoMap"
  satUrl = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
  satAttr = "© Esri"
  
  # --- Marine ---
  seaUrl = "https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png"
  seaAttr = "Map data: © OpenSeaMap contributors"
  # Calm base map used as "Standard" in marine mode (light grey land, pale green woods, white water).
  # Default: Esri Light Gray Canvas (base + labels, no key), recoloured in the browser; green areas
  # come from the OSM tiles. Another marineUrl is shown as it is; marineUrl = "" keeps plain OSM.
  marineUrl = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}"
  marineLabelsUrl = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
  marineAttr = "© Esri, HERE, Garmin, © OpenStreetMap contributors"

  # --- Default View ---
  # Initial center if no GPX is loaded
  startLat = 48.2082
  startLon = 16.3738
  startZoom = 8

  # --- Design & Dimensions ---
  width = "100%"
  height = "600px"
  
  # Responsive Breakpoints
  routeMinWidth = "380px"  # Min width for route list columns
  statMinWidth = "110px"   # Min width for stat boxes

  # Track Line Style
  lineWeight = 4
  lineOpacity = 0.8
  
  # Color Palette (Cycles through these for multiple tracks)
  trackColors = [
    "#e74c3c", "#3498db", "#2ecc71", "#f39c12", "#9b59b6", 
    "#1abc9c", "#e67e22", "#34495e", "#f1c40f", "#e91e63"
  ]

  # --- Markers & Elevation ---
  markerStartColor = "#2ecc71"
  markerEndColor = "#e74c3c"
  elevationHeight = "150px"
  elevationColor = "#2980b9"

  # --- Default Toggles ---
  showStats = true
  showRouteSelector = true  # Route list and toolbar under the map
  elevation = true
  elevationInfo = true # Show/Hide elevation numeric data (gain/loss)
  markers = true
  showUnitToggle = false  # Show km/M toggle button (defaults to km)
  showSeamarks = false    # Show Seamarks overlay option in layer control
  speedProfile = true     # Marine mode: show the speed profile on load
  depthShading = true     # Marine mode: show the "Sea depth profile" layer on load
  download = true         # Show the track download button (📥) in the route list
  # hullSpeed = 6.6       # Hull speed in knots, dashed line in the speed profile
  joinGap = 500           # Join track pieces closer than this many metres (0 = off)
  # units = "M"           # Distance unit on load (km/M); default km, M in marine mode
```

-----

## ⚙️ Shortcode Parameters

Any parameter set in the shortcode will override the global configuration.

| Parameter | Default (if not set in Config) | Description |
| :--- | :--- | :--- |
| **file** | *Required* | Path to the first GPX file. |
| **width** | `100%` | Width of the map container. |
| **height** | `600px` | Height of the map container. |
| **route-min-width** | `370px` | Minimum width for columns in the route selection list before wrapping. |
| **stat-min-width** | `110px` | Minimum width for statistic boxes in the dashboard before wrapping. |
| **show-stats** | `true` | Shows the dashboard (Distance, Elevation, Time). |
| **show-route-selector** | `true` | Show/Hide the route selection panel. |
| **elevation** | `true` | Show/Hide the elevation profile on load. Not used in marine mode. |
| **speed-profile** | `true` | Marine mode only: show/hide the speed profile on load. The 📈 button still opens it. |
| **depth-shading** | `true` | Marine mode only: show the "Sea depth profile" layer (depth shading) on load. With `false` it starts off and can be switched on in the layer menu. |
| **elevation-info** | `true` (`false` with `show-seamarks`) | Show/Hide elevation numeric data (gain/loss). Alias: `elevation_info`. |
| **elevation-height** | `150px` | Height of the elevation chart container. |
| **elevation-color** | `#2980b9` | Hex color code for the elevation chart fill. |
| **markers** | `true` | Show/Hide start/end markers. |
| **download** | `true` | Show/Hide the track download button (📥) in the route list. Site config: `download` under `params.gpx`; a shortcode `download="true"` re-enables it per map. |
| **show-unit-toggle** | `false` | Shows the km/M toggle button. If enabled, map starts in **M** (nautical miles). |
| **show-seamarks** | `false` | Enables **Marine Mode**: Adds layers for **Seamarks**, **Harbors**, and **Sea Profile** (EMODnet Bathymetry, GEBCO fallback). Also defaults to nautical miles, always shows the speed profile instead of the elevation profile and hides the gain/loss figures; set `units` or `elevation-info` to override those two. |
| **join-gap** | `500` | Joins consecutive track pieces of one GPX file into one line when they are at most this many **metres** (and 10 minutes) apart. Useful for files from gpx.studio and similar tools that split a trip into several tracks. `0` switches it off. |
| **hull-speed** | – (no line) | Marine mode only. Hull speed in **knots**; draws a dashed reference line in the speed profile (e.g. `6.6` for a Contessa 32). Without it, no hull speed line is drawn. The speed profile shows speed over ground from the GPX timestamps, smoothed over 3 minutes, with a dashed line for the average; hovering shows speed, course and time and moves a marker on the map. |
| **units** | `km` (`M` with `show-seamarks` or `show-unit-toggle`) | Distance unit on load: `km` or `M` (nautical miles; `nm` still works as an alias). |
| **marker-start-color** | `#2ecc71` | Hex color code for the **Start** marker. |
| **marker-end-color** | `#e74c3c` | Hex color code for the **End** marker. |

### Minimalist Example (No Dashboard)
```go
{{< gpx-map file="tour.gpx" show-stats="false" height="400px" >}}
```

### Minimalist Example (No Route Panel)
```go
{{< gpx-map file="tour.gpx" show-route-selector="false" >}}
```

## 🔢 Versioning & Updates

Releases are semver tags on `main` (e.g. `v1.5.5`). There is no separate stable branch: a plain
`hugo mod get github.com/ravelzh/hugo-gpx-module` resolves to the newest release, and tags with a
pre-release suffix (e.g. `v1.6.0-rc.1`) are never selected automatically.

### Updating an existing site

The version is pinned in your `go.mod`, so updates are deliberate:

```bash
hugo mod get -u github.com/ravelzh/hugo-gpx-module
hugo mod tidy
```

Go modules have no version ranges. A future `v2.0.0` would also require a new module path
(`.../v2`); all `v1.x` releases stay backwards compatible.
