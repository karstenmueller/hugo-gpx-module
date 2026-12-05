# Hugo GPX Map Module

A modern, high-performance, and privacy-friendly Hugo module for displaying GPX tracks on interactive maps. Built with [Leaflet.js](https://leafletjs.com/), it requires no heavy dependencies (like jQuery) and is optimized for speed and user experience.

Map Preview: [Blog Post](https://go-offroad.ch/en/adventures/jtte-tag-138-157-makedonien-bulgarien/#tracks)

## 🌟 Features

* **🚀 High Performance:** Uses **Lazy Loading** (IntersectionObserver) to load the map only when visible, and **Canvas Rendering** for handling large GPX files smoothly.
* **📊 Smart Statistics:** Automatically calculates distance, duration, and elevation gain/loss. Includes **elevation smoothing** to filter out GPS noise (< 5m).
* **🗺️ Multi-Track Support:** Display up to 100 GPX files on a single map with an interactive toggle list.
* **📈 Interactive Elevation Profile:** A D3.js-powered elevation chart with mouse-hover synchronization: hover over the chart to see the corresponding point on the map. Toggle visibility on/off.
* **📋 Route Management:** The sidebar shows a summary per track (distance, elevation, duration) with checkboxes to show/hide tracks, instant GPX download buttons, and "Show All / Hide All / Focus" controls.
* **🌍 Multiple Map Layers:** Switch between **OpenStreetMap**, **OpenTopoMap**, and **Satellite** imagery via an integrated layer control.
* **⛵ Nautic Mode:** For marine adventures: `show-seamarks="true"` switches to a calm chart look (light grey land, pale green woods, white water), overlays **OpenSeaMap** seamarks and adds an optional layer for **Harbors** with contact info and **sea depth shading** (EMODnet Bathymetry for European seas, GEBCO everywhere else; on by default, `depth-shading="false"` turns it off). Distances are shown in **Nautical Miles (nm)**, the chart under the map becomes a **speed profile** (knots over distance, average and optional hull speed as reference lines), and gain/loss figures are hidden by default (override with `units="km"` or `elevation-info="true"`; hide the speed profile with `speed-profile="false"`); marine mode never shows an elevation profile. An optional button (`show-unit-toggle="true"`) switches between **km** and **nm**.
* **🌐 i18n Ready:** UI labels are fully translatable via Hugo's `i18n` system. Includes English and German out of the box.
* **🎨 Fully Customizable:** Custom marker colors, track colors, elevation chart colors, and responsive sizing via parameters.
* **✨ Excellent UX:** Smooth zoom animations (`flyToBounds`), route highlighting on hover, direct GPX download buttons, and **Fullscreen mode**.
* **🔒 Privacy Friendly:** Uses OpenStreetMap and OpenTopoMap tiles. No data is sent to Google.
* **📦 Zero External Dependencies:** All assets (Leaflet, D3) are vendored within the module. No CDNs, fully GDPR compliant and offline-capable.

## 📦 Installation

This project is packaged as a Hugo Module.

### 1. Initialize your project (if not already done)
If your Hugo project is not yet a Go module, initialize it:
```bash
hugo mod init github.com/your-username/your-project-name
````

### 2. Add the Module

Add the following to your site configuration file:

**`hugo.toml`**

```toml
[module]
  [[module.imports]]
    path = "github.com/karstenmueller/hugo-gpx-module"
```

**OR `config.yaml`**

```yaml
module:
  imports:
    - path: github.com/karstenmueller/hugo-gpx-module
```

### 3. Download dependencies

Run the following command in your terminal to download the module:

```bash
hugo mod get github.com/karstenmueller/hugo-gpx-module
hugo mod tidy
```

Without a version suffix this resolves to the newest stable release; pre-releases such as
`v1.6.0-rc.1` are never picked automatically. See [Versioning & Updates](USAGE.md#-versioning--updates).

## 🚀 Quick Start

To display a map, simply use the `gpx-map` shortcode in your Markdown content. The GPX file should be located in your `static/` folder or within a Page Bundle.

**Single Track:**

```go
{{< gpx-map file="hike.gpx" >}}
```

**Multiple Tracks:**

```go
{{< gpx-map 
    file="day1.gpx" 
    file2="day2.gpx" 
    file3="day3.gpx" 
>}}
```

## 📖 Configuration & Usage

This module offers extensive configuration options, including:

  * Toggling markers (Start/End)
  * Hiding the track download button (`download="false"`, or `download = false` under `params.gpx`)
  * Customizing colors
  * Dark mode
  * Disabling statistics

👉 **[Read the full USAGE documentation here](USAGE.md)** for a complete list of parameters and advanced examples.

## 🤝 Contributing

Contributions, issues, and feature requests are welcome! Feel free to check the [issues page](https://github.com/karstenmueller/hugo-gpx-module/issues).

## 📋 Changelog

Release notes are in [CHANGELOG.md](CHANGELOG.md).

## 📄 License

Licensed under the Apache License, Version 2.0. - see [LICENSE](LICENSE) file for details.

## � Credits & Attributions

This module is made possible by these awesome open-source projects:

*   **[Leaflet.js](https://leafletjs.com/)** - The interactive mapping library.
*   **[D3.js](https://d3js.org/)** - For the dynamic elevation profiles.
*   **[OpenStreetMap](https://www.openstreetmap.org/)** - Standard map data.
*   **[OpenTopoMap](https://opentopomap.org/)** - Topographic map tiles.
*   **[Esri / ArcGIS Online](https://www.esri.com/)** - Satellite imagery, the Light Gray Canvas base map of marine mode and the land mask that keeps the depth shading off land.
*   **[OpenSeaMap](https://www.openseamap.org/)** - Nautical seamark overlays and the GEBCO WMS.
*   **[EMODnet Bathymetry](https://emodnet.ec.europa.eu/en/bathymetry)** - Depth shading for European seas (DTM 2024, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
*   **[GEBCO](https://www.gebco.net/)** - Global depth shading where EMODnet has no data (GEBCO 2021 grid).

## 👨‍💻 Author

**Martin Vögeli**

- **Demo**: [go-offroad.ch](https://go-offroad.ch)
- **GitHub**: [@ravelzh](https://github.com/ravelzh)
