---
title: "Marine & Nautical Test"
date: 2023-01-01
---

## Nautical Chart Example

This map has **Seamarks** enabled with `show-seamarks="true"` 

{{< gpx-map
    file="marine.gpx"
    show-seamarks="true"
>}}

## Speed profile hidden, hull speed set

`speed-profile="false"` starts without the speed profile (the 📈 button opens it);
`hull-speed="6.6"` draws the hull speed as a dashed line in the profile.

{{< gpx-map
    file="marine.gpx"
    show-seamarks="true"
    speed-profile="false"
    hull-speed="6.6"
>}}
