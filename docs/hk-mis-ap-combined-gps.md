# AP Combined GPS pins

The read-only AP Combined Operations map requires a verified active HK MIS
assignment with **both** AP‑1 and AP‑2 grants. The single-region filters retain
their existing verified-check-in rule. Combined mode is not exposed on normal
attendance, the legacy Operations endpoint, or any other role.

A location is eligible only during an active field day with a fresh online
tracking signal and reported accuracy between 0 and 1,000 metres. We do not
infer movement from connectivity. When no current site is verified, show a
current GPS pin without a site label. Do not return routes, visit history,
distance, claims or GPS history in this response. No third-party geocoder is
used, and a state is never inferred from an FO's home profile or Store Code
when showing a between-sites point.

## Boundary attribution and build

Source: DataMeet India community, via [geoBoundaries IND ADM1 metadata](https://www.geoboundaries.org/api/current/gbOpen/IND/ADM1/);
[Creative Commons Attribution 2.5 India](https://creativecommons.org/licenses/by/2.5/in/).
Downloaded the published [full ADM1 snapshot](https://www.geoboundaries.org/data/snapshots/1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/gbOpen/IND/ADM1/geoBoundaries-IND-ADM1.geojson),
SHA-256 `dd6318049544f0d13df2c66a53698e98be4f8b08c13916cce31933cf08dd4c40`.
The feature `IN-AP` represents Andhra Pradesh separately from Telangana.

Changes: retain only IN-AP, repair topology, project to EPSG:32644 using
pyproj, inset by 2,250 m, simplify at 160 m with topology preservation, project
back to EPSG:4326, round to six decimal places. Verified locally in Shapely
that the result stays within the source polygon buffered inward by at least
1,990 m in that projected CRS. The resulting smaller polygon is a conservative
authorization geofence, not a legal or cartographic boundary. Pins near the
border can be withheld. Source boundary changes must be rechecked before
regenerating it.
