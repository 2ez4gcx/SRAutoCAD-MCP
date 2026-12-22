# SRAutoCAD MCP

**English** | [Tiếng Việt](README.vi.md)

**AI drafting for construction drawings in AutoCAD:** architecture (KT), structure (KC) with a preliminary TCVN calculation, interior (NT), electrical and plumbing sets from one plan, quantities checked by AutoCAD itself, live Excel workbooks, sheets and PDF, in Vietnamese or English; it also reads, cleans and edits drawings made by others.

![AutoCAD MCP: ask in plain language and the AI draws in your AutoCAD drawing](docs/images/hero.png)

AutoCAD MCP lets Claude work directly in the drawing you have open in AutoCAD. Its main job is drafting: from a scanned or photographed plan, a sketch, a render or a 3D model, Claude draws a complete, layered 2D drawing (walls with clean junctions and material hatches, doors and windows cut into the walls, columns, grids with bubbles, stairs, rooms with measured areas, dimension chains, symbols, a sheet with a title block and a PDF). From the same plan it derives the elevations and sections, draws reinforced-concrete details (beams, columns, footings) with their bar schedule, the interior design set (furniture layout, floor finish and ceiling plans, interior elevations of each wall, joinery shop drawings and the finish schedule), and the electrical and plumbing sets (lighting and power plans with their circuits, single-line and riser diagrams, water supply and drainage plans, riser diagrams, the septic tank) with their calculations and quantities. It also reads drawings, takes off quantities by layer and block, and checks drawings for common problems.

It works like [SketchUp MCP](https://github.com/2ez4gcx/sketchup-mcp): a Claude Desktop extension (`.mcpb`) that runs on the Node.js built into Claude Desktop, plus a small add-in that runs inside AutoCAD (the **SRAutoCAD MCP Bridge**, a .NET add-in). No Python or Node.js install is needed.

Current version: **1.10.0**, based on AutoCAD MCP 1.10.0 (original: [2ez4gcx/autocad-mcp](https://github.com/2ez4gcx/autocad-mcp)). Not in the MCP Registry.

## SRAutoCAD MCP = AutoCAD MCP + SwarmRebuild

Step-by-step guide (install, SwarmRebuild, video tips, troubleshooting, build and release), in Vietnamese: [docs/HUONG-DAN.md](docs/HUONG-DAN.md).

SRAutoCAD MCP is AutoCAD MCP 1.10.0 with **SwarmRebuild** built into its bridge: up to 30 coloured cursors replay an existing drawing into the open one, stroke by stroke, each with one job, timed to the seconds you give, for a demo video. New drawings made by the tools appear the same way.

![SwarmRebuild replaying a finished sample drawing (a house plan and its elevation) in 14 seconds: each cursor has one job, the board lists them](docs/images/swarm-rebuild.gif)

A new drawing, two floors and two elevations drawn by `draw_plan` and `draw_elevation`:

![A new drawing appears stroke by stroke: the plans of two floors, then the view moves to the elevations](docs/images/new-drawing.gif)

- **One cursor, one job**, named after it: grid, structure, walls, doors and windows, stairs, furniture, ceiling, electrical, plumbing, HVAC, fire protection, hatches, symbols, dimensions, notes, title block... The jobs are read from the layers (names of AutoCAD MCP and common Vietnamese and English ones), else from the kind of each object. A large job is shared ("Walls 1", "Walls 2"), each cursor on its own part of the drawing.
- **They work as a team**: a job starts when what it needs stands (doors wait for the walls, dimensions for what they measure), so several jobs go on at once. A board at the left of the view lists the cursors, their job, what they wait for and how far they are.
- `swarm_rebuild` (`path`, `seconds`, `agents`, `window`, `sound`, `board`, `language`, `allow_existing`): `agents` 0 (default) = as many as the drawing keeps busy. Text is typed letter by letter. Blocks, dimensions, tables, multileaders and MText are drawn stroke by stroke; hatches are outlined, then filled. Every object is copied for real with its layer, block and styles, at the end once more as a whole, so the result is the model space of the source drawing: hatches and dimensions stay tied to their lines, groups, draw order, drawing properties and the views of these tools are kept (they can be updated afterwards). Layouts are not copied; the source file is only read. An open drawing that is not empty (`allow_existing`) keeps its own styles, layers and settings, and the result lists what differs. `window` rebuilds one region of a large model (a model with many sheets far apart looks tiny otherwise).
- `swarm_status` shows the progress of each cursor, `swarm_stop` finishes at once (the rest of the drawing is added). While a run goes on, the tools that change the drawing are refused.
- **New drawings appear the same way**: what the drawing tools draw (a plan, an elevation, a furniture plan...) is shown stroke by stroke by the same cursors, view after view, 3 to 30 seconds each by the number of objects, the views of a set shorter. Only the display is played: the objects are in the drawing, complete, when the tool returns, in one Undo step, so saving, quantities and the next tools do not wait. Screenshots, PDF export, layouts and changing to another drawing wait until all is shown (never past the time limit of the command: then the rest appears at once). A view drawn again with `update: true` appears at once, and so does anything drawn while a layout or a 3D view is on the screen. `swarm_live` turns it off or on in a chat and sets the seconds, the cursors, the board and the sound; `swarm_stop` shows the rest at once.
- Typed in AutoCAD: `SRSWARM` (asks for the file, the seconds, the number of cursors and the sound) and `SRSWARMSTOP`.
- Each copied object is its own Undo step, so Undo does not remove the whole rebuild: to start over, use a new drawing (or close it without saving).
- Only the tools of SRAutoCAD MCP wait for a run. Edits made meanwhile through AutoCAD MCP (the original extension) or by hand in AutoCAD are not blocked: they are kept and the run goes on (the status then warns that hatches and dimensions may have lost their links).
- It is an animation, not AI agents at work: a rebuild replays a finished drawing (the board says so), and a new drawing is made by the drawing tool Claude calls, before the cursors show it.

It installs beside AutoCAD MCP without clashing:

| | AutoCAD MCP | SRAutoCAD MCP |
|---|---|---|
| Claude extension | `autocad-mcp` | `srautocad-mcp` |
| AutoCAD add-in | `AcadMcpBridge.bundle` | `SRAcadMcpBridge.bundle` |
| Port | 9877 | 9878 |
| AutoCAD commands | `MCPSTATUS`, `MCPSTART`, `MCPSTOP`, `MCPPORT`, `MCPLOG` | `SRMCPSTATUS`, `SRMCPSTART`, `SRMCPSTOP`, `SRMCPPORT`, `SRMCPLOG`, `SRSWARM`, `SRSWARMSTOP` |
| Settings and log | `%APPDATA%\AcadMcp` | `%APPDATA%\SRAcadMcp` |

Drawings made by either keep the same view records, so each can edit the other's drawings. With both installed, Claude sees the drawing tools twice (once per extension): disable the one you do not use in Claude Desktop (Settings > Extensions) to keep the tool list short.

## Features

95 tools. Lengths are in drawing units (mm in a metric drawing), areas in m², angles in degrees counter-clockwise from +X.

| Group | Tools |
|---|---|
| Read & quantities | `ping`, `drawing_info`, `list_layers`, `list_blocks`, `query_entities`, `selection_info`, `quantity_takeoff`, `check_drawing`, `measure_model`, `verify_quantities`, `list_views`, `standardize_layers`, `read_plan`, `revision_cloud`, `describe_drawing`, `describe_folder`, `compare_drawings`, `check_annotations`, `list_texts` |
| Standards | `setup_layers`, `setup_styles` |
| Drawing & editing | `draw_plan`, `draw_entities`, `define_block`, `insert_plan_symbols`, `transform_entities`, `stretch_entities`, `set_properties`, `replace_text`, `update_texts`, `convert_vietnamese_text`, `clean_drawing`, `delete_entities`, `select_entities`, `undo`, `purge_drawing` |
| Elevations, sections & structure | `draw_elevation`, `draw_section`, `draw_roof_plan`, `draw_door_schedule`, `draw_stair_detail`, `draw_finish_quantities`, `draw_structure_plan`, `draw_beam_schedule`, `draw_slab_rebar_plan`, `draw_column_schedule`, `draw_structure_notes`, `draw_structure_detail`, `rebar_schedule`, `structural_calc`, `draw_quantity_schedule` |
| Interior design | `draw_furniture_plan`, `draw_floor_finish_plan`, `draw_wall_finish_plan`, `draw_ceiling_plan`, `draw_interior_elevation`, `draw_joinery_detail`, `material_schedule`, `furniture_schedule`, `lighting_calc` |
| Electrical & plumbing | `draw_electrical_plan`, `draw_electrical_diagram`, `electrical_calc`, `draw_plumbing_plan`, `draw_plumbing_diagram`, `plumbing_calc`, `draw_mep_notes`, `draw_cable_tray_plan`, `cable_tray_schedule` |
| Air conditioning & fire protection | `draw_hvac_plan`, `hvac_schedule`, `draw_fire_plan`, `fire_schedule` |
| Images, PDF & 3D sources | `import_pdf`, `retype_pdf_text`, `view_image`, `attach_image`, `manage_images`, `import_drawing`, `screenshot`, `set_view` |
| Sheets & files | `create_layout`, `update_title_blocks`, `retitle_view`, `draw_cover_sheet`, `draw_drawing_list`, `export_pdf`, `save_drawing`, `open_drawing`, `close_drawing`, `new_drawing` |
| Scripting | `run_lisp` |
| Setup | `install_autocad_bridge` |

Highlights:

- **Asks before it assumes**: before drawing, Claude lists what the request leaves open (dimensions it cannot read, heights, roof, materials, furniture, structural sizes...) with the value it would use, and draws once you confirm or change them. `draw_plan`, `draw_elevation`, `draw_section`, `draw_structure_detail` and the interior drawing tools take `dry_run=true` to list the defaults they would apply without drawing, and every result reports the defaults it used (`assumed`).
- **A complete plan in one step** (`draw_plan`): Claude describes the plan in millimetres, as read from the image (wall axes and thicknesses, openings by wall and offset, columns, grids, rooms, stairs, levels, section marks, north arrow) and the tool draws it all in one Undo step:
  - walls are unioned, so L, T and X junctions come out clean, with a different hatch per material (brick, concrete, block, light, stone, solid);
  - doors (single, double, sliding), windows and plain openings are cut out of the walls, with leaf, swing arc and glazing lines;
  - columns are cut out of the walls and hatched; a column can be placed at every grid intersection;
  - grids get bubbles at both ends (1, 2, 3... across, A, B, C... up), exterior dimension chains (openings, grid spacing, overall size) are added on the sides you choose;
  - **room areas are measured from the walls, never typed**: each room is a point inside it; the label shows the name and the measured area (a name wider than the room is wrapped onto two lines and the label kept off the walls), a closed boundary goes on `A-AREA` (not plotted) for takeoffs, and spaces closed by walls but without a room are reported.
- **Elevations and sections from the plan** (`draw_elevation`, `draw_section`): built from the same description as `draw_plan`, so they always agree with it. Heights (floor, ground, wall top, door heads, window sills and heads, foundation) and roofs (gable with either ridge direction, pitch, overhang, or flat with parapets; several roofs, e.g. a porch) are given once.
  - elevations from any side: the nearest walls and columns win, hidden lines are removed, roofs show the eaves side (tile ribs) or the gable end, doors and windows with frames, plinth and ground lines, level marks, height dimension chains, grid bubbles with their spacing, title;
  - sections along the plan's section mark (or any cut line): slabs, roof slabs, lintels and the beams under the slabs on every cut wall drawn solid (poché, `beam_depth` default 300), cut walls hatched with lintels over the openings they cross, each room's ceiling at its finish level with its drop bands and hangers up to the slab and its ceiling and floor codes, level marks on both sides tied to the building by extension lines, footings with lean concrete, floor slab and fill, a porch slab out to its columns, the roof cut, walls, doors and windows seen beyond, room names, levels and grids;
  - ornaments seen in a photo (gable windows, cladding, finials) are added with `draw_entities` on `A-ELEV`.
- **Five sets, five files**: architecture (KT), structure (KC), interior (NT), electrical (Đ) and plumbing (N) are separate drawings, as a design office issues them. Each is made with `new_drawing` from the same plan description and has its own cover, drawing list (`draw_drawing_list`, sheet KT-00 / KC-00 / NT-00 / Đ-00 / N-00), sheet numbers and title block item (KIẾN TRÚC, KẾT CẤU, NỘI THẤT, ĐIỆN, CẤP THOÁT NƯỚC). The structural, interior, electrical and plumbing tools work in a file without the architectural plan: AutoCAD computes the room outlines from the plan description without drawing it (`draw_plan rooms_only`). Example: `examples/Nha-pho-5x18-KT.pdf`, `-KC.pdf`, `-NT.pdf`, `-DIEN.pdf`, `-CTN.pdf`.
- **Roof plan** (`draw_roof_plan`), for flat roofs:
  - the parapets and the stair tower of the top floor, with grids and dimensions;
  - the tower roof hatched, the roof terrace;
  - floor drains with falls (i=2%) and rainwater pipes;
  - the levels of the terrace, the parapet top and the tower roof;
  - notes on waterproofing, screed to falls and pipes.
- **Cover sheet** (`draw_cover_sheet`): "HỒ SƠ BẢN VẼ <set>", the phase, project, item, client, consultant, contractor, location, date; every set starts with its cover and its drawing list.
- **Door and window schedule** (`draw_door_schedule`):
  - every type (by tag, kind and size, on every floor) drawn in elevation with its frame, leaves and opening direction (dashed lines meet on the hinge side) and glazing;
  - its width, height and sill dimensions, its tag and count;
  - the table: tag, kind, W x H, sill, count by floor, description;
  - without a plan of `draw_plan`, the doors of the SketchUp model drawn with `insert_plan_symbols` (or of its JSON file): sizes and counts from the model, tags on the plan with `tags: true`; how they open is assumed and listed.
- **Stair detail** (`draw_stair_detail`), for a U stair:
  - the stair plan on each kind of floor (start, typical floors grouped, arrival) at 1:50, with the walls around it, the treads numbered, run / landing / width dimensions (n x going), floor and landing levels, grids and the section mark;
  - section 1-1 along the flights: the cut flight with its RC waist slab and landing, the flight beyond, slabs and walls cut, handrails with balusters, riser dimensions (n x riser) per flight, floor heights and levels;
  - build-up notes of treads and landing, with 2h + b;
  - the tread and handrail detail at 1:20 (granite, mortar, brick steps, waist slab, plaster, handrail, balusters), drawn apart: one sheet holds both through `create_layout views`.
- **Preliminary structural calculation** (`structural_calc`), to be checked, calculated again and signed by a licensed structural engineer:
  - loads by TCVN 2737:2023: slab build-ups, live loads by room (rooms 1.5, halls and stairs 3, balconies 2 kPa ...), partitions, walls on the beams less their openings, self-weight;
  - slab panels shared out to their beams (two-way trapezoid / triangle, one-way), continuous beams with the live load on all / odd / even spans, end supports qL²/24;
  - bending and shear by TCVN 5574:2018 (αm, ξ ≤ ξR, As, bars; stirrups at the supports and midspan), bending from the equivalent loads, shear and reactions from the loads really carried; a beam that ends on another beam and a column planted on a beam are point loads on it; the designed bars go to `draw_beam_schedule`;
  - column loads floor by floor down to the footings; the columns sized for their load (220x220, 220x300, 300x300 ... with φ by l0/h), the pad footings sized for the soil pressure (side, thickness by punching, mesh by bending, at most four types), with a note when the pads overlap (strip footings or a raft) or stand on the site boundary; `draw_structure_plan` then draws these columns (C1, C2 ...) and pads (M1, M2 ...);
  - slabs (two-way panels by Marcus, one-way strips), stairs and cantilever balconies designed too: their bars go to the bar schedule;
  - a sheet of tables (materials, slab loads, build-up, beams, columns and footings, assumptions) with the sign-off: calculated, checked, structural lead (name, licence No., signature, date); CSV for Excel;
  - `xlsx_path`: a live Excel workbook: the inputs in yellow cells (materials, layer thicknesses and unit weights, load factors, live loads, soil pressure, column and footing sizes, q, bars), everything else as formulas (g, p, M, αm, ξ, As, checks, stirrup spacing, column capacity, footing area), so it calculates again when a value changes.
- **Bar schedule and bill of quantities** (`draw_quantity_schedule`):
  - the bar schedule of the whole set: footings, columns, ground beams, beams, slabs, stairs and balconies as designed; laps and anchorage, weights as table formulas, totals per diameter, flowing over pages;
  - the bill of quantities with how each item is made up (like parts × one part): excavation of the pits and trenches, backfill and surplus soil; lean concrete, concrete and formwork of footings, column stubs, ground beams, the slab on grade and the fill under it, columns per storey, beams, slabs, stairs; steel by grade; brick walls by thickness (m², m³) less the openings, lintels, brick stair steps; plaster inside, outside and of the soffits; CSV for Excel. The working space of the excavation and the ground slab are options, and what is assumed is listed;
  - `xlsx_path`: the whole structural workbook (the calculation, the bar schedule with its weights as formulas, the quantities as formulas of how they are made up).
- **Architectural finish quantities** (`draw_finish_quantities`): floor tiles by finish, wall tiles, skirting; skim coat and paint inside, outside (the faces with no room on their side, plinth, parapets) and of the ceilings; gypsum ceilings; waterproofing of toilets, balconies and the roof terrace; screed to falls and the tower roof; stair granite and railings, balcony railings; doors and windows by type. The rooms and finishes are those of the interior set. Balconies count with their tiles, waterproofing and soffit; the walls around a roof terrace count at the height of the parapet. A table with the quantity of every floor, CSV, and a live Excel workbook: the finishes are formulas over the sheets of rooms, outer faces and doors, so a changed size or height recalculates the bill.
- **Quantities that can be checked** (`rules`, `verify_quantities`, `measure_model`): the bills are sums over one model of what is built, never a room area times a material:
  - finishes are measured face by face: a wall face by the height of the wall behind it, with its openings and their reveals; the vertical face of a dropped ceiling; treads, risers and the stepped skirting of a stair; the floor under the doors; the waterproofing turned up the walls between the doors; sloped soffits and roofs; with the structure of `structural_calc`, the sides of beams under a painted soffit and the faces of columns that stand out of the walls;
  - concrete is measured as solids, and where members meet the junction belongs to one of them only, so the sum of the lines is the volume poured;
  - every line carries two numbers, the quantity by a rule set and the geometric net. The default set follows Appendix VI of Circular 13/2021/TT-BXD, kept as the last detailed rule set although Circular 37/2026 has replaced that circular with principles only (an opening under 0.25 m² is not deducted from masonry and finishes, under 1 m² from formwork, a void under 0.1 m³ from concrete; the column-beam node counts with the beam, what lies in the slab thickness with the slab; three decimals); `rules: "NET"` gives the geometry as it is, and `rules: {base: "PL6", void: {finish: 0.5}}` a company's own thresholds;
  - each bill runs its cross-checks (rooms + walls = floor plate, every opening deducted on two faces, sum of the net volumes = union of the solids, backfill + buried = excavation...) and reports those that fail; the workbooks list every face and every member with live formulas and a check sheet;
  - `verify_quantities` rebuilds the structure as solids and the finish faces as regions in AutoCAD's own modeler and compares. On the sample house the union of the 166 members is 86.146 m³ in AutoCAD and in the bill, the 127 faces measure 1396.652 m² in both, and the floor plate of every floor agrees ([`examples/Nha-pho-5x18-kiem-tra-khoi-luong.json`](examples/Nha-pho-5x18-kiem-tra-khoi-luong.json)). `measure_model` gives the same independent measure for any prisms and faces. The method and its sources are in [`docs/quantity-model.vi.md`](docs/quantity-model.vi.md) (Vietnamese).
- **Consistent layers in drawings made by others** (`standardize_layers`): every entity goes to one standard set of layers (these tools' A-/S-/E-/P- layers or a company standard) by what it is: the purpose read from the layer name (Vietnamese with or without accents, English, Chinese, AIA-like codes, bound-xref prefixes dropped), the entity type where the name says nothing or says otherwise (a dimension goes to the dimension layer wherever it was), the block of an insert (door, level mark, grid bubble, title block), and the weight it plots with (from the layouts' .ctb) for linework on pen-named layers ("0.3", "net manh") or on layer 0. Entity colours, linetypes and lineweights become ByLayer except where the drawing would then plot differently (a bold line stays bold, a dashed one dashed; `keep_look: false` takes the standard's weights). Emptied layers are purged; layer 0 inside blocks, Defpoints and xref layers are left alone. A dry run comes first (the mapping layer by layer, also as CSV to correct in Excel and give back as `mapping_csv`); `apply: true` does it in one Undo step and checks that every entity is still there; `files` + `out_dir` processes many drawings, saving new copies (originals never written). On 13 real drawings from other offices: 1,487 layers became 334, every entity kept, the plotted sheet unchanged. Method and limits: [`docs/layer-standard.vi.md`](docs/layer-standard.vi.md) (Vietnamese).
- **Reading the plan of a drawing made by others** (`read_plan`): walls (pairs of parallel faces at a wall's thickness, their ends run on to the walls they meet), openings (a door where a swing arc or a door block is, double when two leaves, a window where glazing or a window block is, with their tags), columns, grids with their bubbles and room names become the plan description of `draw_plan`. A plan inside a block or a bound xref is read through it; without a window the areas of the model space are ranked by door swings, room names and walls in both directions (sections and elevations have parallel lines too). `preview` draws what was read over the drawing on a non-plotting layer; `adopt` moves what was read and the old dimensions to the frozen layer X-OLD-PLAN (nothing deleted) and draws the plan in place, so it is updated like a plan drawn here. On the sample house every wall, opening, grid and room was read; on another office's drawing most interior walls and the rooms were, not its thin curtain walls. Method and limits: [`docs/read-plan.vi.md`](docs/read-plan.vi.md) (Vietnamese).
- **Vietnamese and English sets:** Vietnamese by default (decimal comma, TCVN titles and codes); `setup_layers` with `language: "en"` (or `language` on any tool) draws the whole set in English: titles and scale lines (SCALE 1:50), notes, legends, schedules, CSV and Excel files, joinery notes, and the codes of each discipline (boards DB-1 and MDB, circuits AC/WH/CK/PU, load symbols Pd, Id, Kd; pipes CW, HW, SP, WP, RWP, VP, shaft SH, septic tank ST, manholes MH; beams B2./GB./RB., footings F1) with decimal points. Rooms may be named in either language: BEDROOM, KITCHEN, BATHROOM, OFFICE are recognised as well as PHÒNG NGỦ, BẾP, WC, VĂN PHÒNG (whole words: "ĂN" is not read in "VĂN PHÒNG"). Checked by drawing the five sample sets in English and finding no Vietnamese left but the names the user typed.
- **Assumptions confirmed before drawing:** a drawing tool called without `confirmed: true` draws nothing when it would assume values the request did not give (wall thicknesses, heights, roof, finishes, sizes...): it returns them for the user to confirm or change, then the call is made again with `confirmed: true`. Redrawing a view in place (`update: true`) keeps what was confirmed. `AUTOCAD_MCP_CONFIRM=0` turns this off for scripted runs.
- **Outer walls and partitions:** a wall with no thickness is 200 when it stands on the outside of the building and 100 when it is a partition between rooms (found from the plan itself); `wall_thickness` and `partition_thickness` change them.
- **Project data once, on every sheet (fields):** the project, location, item, client, consultant, contract, phase and the people who sign are kept once in the drawing properties (DWGPROPS, Custom) and the title blocks and the cover show them by fields. A sheet that does not give them shows what the drawing has; `update_title_blocks` with `project: {...}` (or DWGPROPS in AutoCAD) changes them on every sheet at once. The scale (viewport) and the drawing number (layout name) were fields already. Every value and label is fitted to its cell, again after a change, and `check_drawing` reports a value wider than its cell.
- **Key plans and callouts:** `draw_key_plan` draws the door and window location plan (every opening tagged, a table of the tags with type, size and count) or the elevation key plan (a key A B C D in each room); `draw_detail_callout` the detail callout bubble, whose sheet number is a field of that layout: rename the sheet and the callout follows. The drawing list lists the sheets by fields too (number, drawing name and scale follow the layouts and their title blocks) and puts each sheet's place (3/12) in a title block that has a sheet cell.
- **Dimensions on every side with openings:** by default the plan dimensions the bottom and the left, and the top and the right where their outer walls have openings.
- **Is the set complete?** `check_drawing` adds a `presentation` checklist for a drawing these tools made: grid lines, dimension chains on every side with openings, interior dimensions, room names, opening tags, level marks, north arrow, sections and their cut lines on the plan, elevations, door schedule, sheets and drawing list, each with how to fix it.
- **Accuracy checks built in:**
  - `attach_image` fits the scale of a scan or photo to several printed dimensions and says how far each is off and whether the image is stretched; `dimension_chains` checks that the parts of a printed chain add up to its total before anything is drawn.
  - `lighting_calc` reads the photometric file of each light (IES LM-63 or EULUMDAT) instead of an idealised beam, lets furniture taller than the work plane shade it, and takes the reflected light by where the light first lands (the old shortcut read 6 to 8% high).
  - `structural_calc` checks every column in eccentric compression storey by storey (TCVN 5574:2018 8.1.2.3): the moment the beams cannot balance at the column, the random eccentricity, second-order effects; edge and corner columns that fail go up a size. No sway moments (wind, earthquake): it stays a preliminary calculation.
  - Quantities: the skirting goes round the columns that stand out, beam sides stop where another beam meets them, a suspended ceiling is open where a straight flight passes.
  - `material_schedule` `compare_with` sets the schedule beside another bill of the same building by code (a SketchUp MCP takeoff, a surveyor's sheet) and lists the differences.
  - One reader of room names (whole words, Vietnamese or English) serves finishes, doors, loads, quantities, electrical and plumbing.
  - `read_plan` reads a plain gap of a door's width as a door and says so.
- **More geometry:**
  - Curved walls: `bulges` on a wall (as in a polyline) make an arc of short chords, at most 5 mm off the true curve, so elevations, room areas and quantities follow it; a door or window on the curve stands in a straight chord of its own.
  - Hip roofs (`type: "hip"`): elevations from every side, sections cut anywhere, the area on the slope with the lengths of the hips and the ridge.
  - L stairs (two flights and a quarter landing) and spiral stairs in the plan and the quantities: treads, risers, handrails, soffits, their footprint off the floor and the ceiling open above them. Straight and L stairs also in the structure (the well in the slab above, the waist slab designed, its concrete, formwork and bars), in sections along their flights and in `draw_stair_detail type: "straight"`; a spiral stair opens its well in the slab and is listed as steel or precast, by its maker.
  - Roofs as planes: several pitched roofs that meet (an L or T house) are measured where each slope is the roof, with the valleys where they meet; a roof that runs into another has no overhang at that end; hip roofs take `pitch_end` (ends steeper or flatter than the long sides). The bill lists the ridges, hips and valleys in metres, and `draw_roof_plan` draws the eaves, ridges, hips, valleys and the falls with their pitch. Limit: an elevation draws each roof's outline in full (the lines of one roof seen through another are not hidden).
  - Plumbing as a 3D network: the runs at the height of their system, the drops to the taps, the trap arms, the stacks and downpipes; the fittings (elbows, tees, crosses, reducers, end connectors) counted at its nodes by system and size instead of a lump sum. The electrical bill counts the junction boxes, conduit elbows and back boxes along the routes of the circuits.
  - Company measurement rules: `rules` takes the path of a JSON rule set (`docs/rules-template.json`), and the extension setting *Measurement rules* makes it the default of every bill.
- **Interior sets, details that came up on a real project:**
  - Furniture: `tv_cabinet` takes `tv: false` (the low cabinet alone), `sideboard` is a credenza of its own, and coffee and dining tables can be round (`shape: "round"` or `diameter`, chairs around a round dining table).
  - The legend and notes of the furniture, floor, wall and ceiling plans go beside the plan, past its walls, dimensions and grid bubbles, where the drawing is free (else below, left or above). `notes_at` places them by hand; the result gives their window.
  - The plan copies take their own `dimensions` (sides or false) and `interior_dimensions` (off by default).
  - `draw_floor_finish_plan` takes `zones`: a carpet set into the stone floor gets its own joints, tag and area, taken off the room.
  - `draw_ceiling_plan` takes `lights` placed by the designer (downlight, spot with its aim, linear, slot diffuser, access panel), counted by code in the legend; `rooms[].ceiling.grid` draws a T-bar grid.
  - `draw_interior_elevation` takes `wall_finishes` (one wall in back-painted glass, the others painted) and `titles`.
  - `setup_styles` and `draw_plan` keep the LTSCALE of a drawing that already has views; unknown `heights` keys are reported; an opening error names its tag.
  - `list_texts` / `update_texts` reach the attributes of multileader notes (`handle:TAG`); `export_pdf` says when the PDF is open in a viewer (`if_locked: "rename"` writes another name); `manage_images` unloads, reloads, replaces and purges images; `retitle_view` changes a view title with its underline; `create_layout` takes a view id instead of a window; `update_title_blocks` writes a revision into every sheet.
- **Working on drawings made by others** (`describe_drawing`, `stretch_entities`, `replace_text`, `convert_vietnamese_text`, `compare_drawings`):
  - `describe_drawing` reads the map of a drawing: its sheets (layouts and their viewports, or frames drawn in model space, extended frames included, with paper and scale found from their size), title blocks, and the views on each sheet from their titles (plan, elevation, section, detail, schedule... in Vietnamese, English and Chinese, a title written in two languages counted once) with floor, scale and model window, fitted to what is drawn there.
  - `stretch_entities` stretches part of a drawing in place, as STRETCH: move a wall, and its faces, hatch (arcs keep their bulge), doors and dimensions follow; the area written in a room outline that changes is recalculated.
  - `replace_text` finds and replaces text in texts, mtext, attributes, dimension overrides, table cells and block definitions, with a preview.
  - `convert_vietnamese_text` turns texts typed for the legacy TCVN3 (.VnTime) and VNI (VNI-Times) fonts into Unicode and moves their styles to Arial; a style whose font has another name (an SHX font) is found by what its texts read.
  - `compare_drawings` compares the drawing with an earlier version on disk and clouds what changed.
  - `transform_entities`, `set_properties`, `delete_entities` and `draw_entities` take `revision` too, so hand edits are clouded as they are made.
  - `check_annotations` finds dimensions written over with a value they do not measure and area texts that are not the area of their room outline, and fixes them on request (clouded with `revision`).
  - `list_texts` lists the texts of a drawing (distinct texts, language, handles; CSV), and `update_texts` sets many texts by handle in one step: review the wording, or translate a bilingual drawing.
  - `clean_drawing` removes entities drawn twice, zero-length entities and empty texts, and merges overlapping lines (as OVERKILL), with a preview.
  - `describe_folder` reads every DWG of a folder in the background, without opening them, and writes the register of sheets (Excel or CSV).
- **Revision clouds** (`revision`, `revision_cloud`): every drawing tool takes `revision` (a number, or `{no, note}`) with `update: true`: the view as it was is compared with the view as it is now, entity by entity, and the places that changed are clouded on A-ANNO-REVS with the delta of the revision number. A changed outline is clouded only where its vertices moved, not around the whole floor. The clouds of a revision are a view of their own. `revision_cloud` clouds places given by window, handles or points (edits made entity by entity on an old drawing), and `create_layout` writes `title_block.revisions` into the revision rows of each sheet.
- **Changing a drawing instead of drawing it again** (`update`, `list_views`): what each drawing tool draws is a view, and the drawing itself keeps a record of its views and the plan description they were drawn from:
  - every drawing tool takes `update: true`: its earlier view (the same floor, section mark, room...) is erased and the new one drawn where it stood, in one Undo step, so the sheets keep showing it; a view that outgrew the old one is reported so its sheet can be made again;
  - change the building by giving `draw_plan` the changed description with `update: true`; the result lists the views still drawn from the old plan (`stale_views`): update each one and the set is consistent again, the bills included;
  - `list_views` shows the views of a drawing with the arguments they were drawn with and, with `plan: true`, the plan description kept in it. Both live in the DWG, so a drawing reopened in another session, or weeks later, is changed the same way without describing the house again;
  - a drawing these tools did not make has no views: it is edited entity by entity (`query_entities`, `transform_entities`, `set_properties`, `delete_entities`, `draw_entities`).
- **Electrical set** (`draw_electrical_plan`, `draw_electrical_diagram`, `electrical_calc`, `draw_mep_notes`), from the same plan:
  - lighting plans: the lights by the ceiling rules of the interior set, extract fans in the WCs, outdoor wall lights; one switch per room by its door (latch side; WC switches outside the WC) with a gang per group of lights, two-way switches at the stairs; the wiring of each circuit and its home run to the board, named L1, L2...;
  - power plans: sockets by the kind of room (bedside, desk, TV wall, worktop, weatherproof in WCs and yards), hob outlet, wall air conditioners sized at 600 BTU/m², water heaters, the pump, data and TV outlets to the data cabinet, the meter at the front;
  - a board on each floor by the stair (the main board TĐ-T on the ground floor); circuits of at most 10 lights or 8 sockets, a circuit for each air conditioner, water heater, hob and the pump; breakers (MCB, RCBO 30 mA) and Cu/PVC cables chosen from the current, lengths from the routes, voltage drop;
  - the single-line diagram with the schedule of each board, the riser diagram, the earthing detail, the general notes and legend;
  - `electrical_calc`: the load calculation and the bill of quantities (lights, switches, sockets, air conditioners, boards and breakers, cables by size, conduit, earthing) as a sheet with the sign-off of the electrical engineer, a CSV and a live Excel workbook (currents, breakers, cables and voltage drops as formulas).
- **Cable trays, conduit and data** (`draw_cable_tray_plan`, `cable_tray_schedule`), over a plan of any drawing:
  - power and data trays at their real width with their supports; every circuit leaves the tray where it passes nearest and reaches its points in conduit at right angles; points are given or read from the device blocks of the drawing;
  - conduit sizes from their fill, the fill of the trays, and warnings: a full tray, two trays crossing at one height, power and data closer than 300 mm, no room above the ceiling;
  - the bill: trays with elbows, tees, joint plates and bonding, brackets, threaded rods cut from bars, anchors, conduit by size with its fittings, wires by section and core, data cables measured outlet by outlet, with the waste and what to order in whole bars, coils and boxes (drawn table, CSV, live Excel).
- **Air conditioning and ventilation** (`draw_hvac_plan`, `hvac_schedule`), on the plan of `draw_plan` or over a drawing by others (rooms as outlines or closed polylines):
  - the cooling load of every room by its use, and the units for it: wall units where the power plan has them, ceiling cassettes, or ducted units with their supply duct, diffusers and return grilles;
  - outdoor units on the outside wall, in a row or on the roof, clear of windows; refrigerant pipes with their length against the usual limit; condensate pipes to the nearest WC or yard with their fall;
  - extract fans of the WCs and the kitchen hood to the outside; fresh air by the number of people (TCVN 5687:2024) with its fan, intake and sized ducts, drawn at their real width;
  - warnings: ducts that cross or do not fit over the ceiling, an intake near an outlet, units that differ from the power plan;
  - the bill of every floor drawn (units, pipes by diameter, ducts by size with the area of sheet, insulation, fittings, hangers, diffusers, fans) with the waste and what to order, the tables of loads and of air, as a sheet, a CSV and a live Excel workbook. Preliminary: an air conditioning engineer checks it.
- **Fire protection layouts and counts** (`draw_fire_plan`, `fire_schedule`), on the same plans:
  - alarm: smoke and heat detectors placed so that every spot of the ceiling is in reach (TCVN 7568-14:2025), clear of lights and grilles, call points and sounders by the ways out, the panel, the wiring;
  - water: sprinklers with pipes sized by the heads they feed (TCVN 7336:2021), valve, riser, hose cabinets that reach every spot;
  - escape: extinguishers by area and walking distance, exit and direction signs, emergency lights (TCVN 13456:2022);
  - with the use, storeys, area and height of the building, what QCVN 10:2025/BCA asks for. These thresholds were read from published summaries: check the original;
  - the devices by room and floor and the bill. It is a layout for the architectural set and the estimate, not a fire design: a qualified firm designs it and the authority approves it.
- **Plumbing set** (`draw_plumbing_plan`, `draw_plumbing_diagram`, `plumbing_calc`, `draw_mep_notes`):
  - a shaft in the corner of the WCs, the same on every floor, with the soil and waste stacks and the supply risers;
  - supply plans: the meter, the pump up to the tank on the stair tower roof, one gravity branch per floor in PPR (trunk with tees to every fixture), hot water from a water heater in each WC, a stop valve on each branch; the fixtures come from the furniture plan or default to a toilet, shower and basin per WC, a sink in the kitchen run and a washer in the yard;
  - drainage plans: soil, waste and rainwater as separate uPVC systems with their sizes and slopes, floor drains, the rain downpipes of the roof and balconies, the 3-compartment septic tank under the ground floor, the manholes and the drain to the street;
  - the supply and drainage riser diagrams, the septic tank and manhole details, an enlarged WC plan;
  - `plumbing_calc`: the demand of a dwelling (TCVN 4513:1988 equivalents, q = 0.2 N^(1/a) + K N), the riser size, the roof tank, the head at the highest shower against the 3 m minimum (booster pump advised under 8 m), rainwater per downpipe (TCVN 4474:1987, Q = K F q5 / 10000 with K = 2), the septic tank volume, and the bill of pipes by system and diameter, fittings, fixtures and equipment, with the sign-off, CSV and a live Excel workbook.
- **Structural set** (`draw_structure_plan`, `draw_beam_schedule`, `draw_structure_notes`):
  - `draw_structure_plan floor=foundation` draws the foundation plan: pad footings M1 under the columns (hidden), ground beams GM under the ground floor walls, the footing size and bottom level;
  - `draw_structure_plan` draws the framing plan of each slab (floor 2, 3 ... and the roof):
    - beams along the load-bearing walls of the floor below (partitions under 150 mm stand on the slab), named per slab (D2.1 ..., DM.1 for the roof) with b x h and their count;
    - columns at the wall nodes and where the plan draws its own (`columns`, `grid_columns`), a free-standing one with beams to the next column or wall in line; a column no beam reaches, or a slab corner without beams, is reported;
    - the slab thickness, wet rooms and balconies lowered 50 (hatched), stair openings crossed;
    - grids with bubbles and dimensions.

    Sizes are preliminary (h = span/12, rounded up to 50, 300-700) and reported as assumed, for the engineer to confirm.
  - `draw_beam_schedule` gives every beam type its support (GỐI) and midspan (NHỊP) sections, with the slab flange, the FL level, bars and stirrups, titled "DẦM D2.1 (200x400) - SL: 02".
  - `draw_structure_notes` draws the general notes as tables:
    - materials (B20 / B15 / B7.5, CB240-T / CB300-V);
    - concrete cover by member;
    - anchorage and lap lengths by diameter;
    - typical lintels by span;
    - numbered notes (TCVN 5574:2018 defaults, every value can be given).
- **Slab bars, columns, strip and raft foundations** (after `structural_calc`):
  - `draw_slab_rebar_plan`: the bars of each slab over its beams (bottom bars both ways, top bars over the beams, edge and balcony bars) with their marks, spacing, length and how far they reach, stopped at the stair wells, with the bar table of that slab;
  - `draw_column_schedule`: a section per column mark, the table of the columns (grid positions, levels, load, bars, ties, steel) and their elevations with the laps over each floor;
  - foundations on soil too weak for pads: strip footings or a ribbed raft, chosen or given, with their plan, details (`draw_structure_detail kind=strip | raft | foundation`), bars and quantities.

    All of it preliminary, for the structural engineer to check, calculate again and sign.
- **Structural details** (`draw_structure_detail`, `rebar_schedule`): cross-sections with bars and 135° stirrup hooks, beams over several spans (bottom and top bars, support bars over a fraction of the span, dense and normal stirrup zones, sections 1-1 and 2-2), pad footings with mesh, column starter bars, ties and levels; bar marks with leaders, each different bar with its own mark. Every detail returns its schedule rows; `rebar_schedule` combines them into the bar schedule (bars, total length, weight d²/162 kg/m per row, per diameter and overall) as a table and a CSV. Sizes and bars come from the engineer: the tool draws, it does not design, and it warns when bars do not fit the clear spacing.
- **Interior design** (from the plan of `draw_plan`; material codes as in SketchUp MCP: FL floor, SK skirting, WL wall, CL ceiling, JN joinery, FN furniture, SN sanitary, EQ equipment, LT lighting, one code per specification):
  - `draw_furniture_plan`: a 1:50 copy of the plan with a furniture library (beds, nightstands, wardrobes, sofas, tables and chairs, desks, TV cabinets, kitchen base and wall cabinets with sink and hob, hood, fridge, washer, toilet, vanity, shower, bathtub, shoe cabinet, bookshelf) placed against a wall of a room by offset, code tags kept clear of each other, room names moved clear of the furniture and the door swings, elevation keys A-D;
  - `draw_floor_finish_plan`: the real tile or plank joints of each room (centred tiles or from a start point, staggered planks) kept clear of the room names, code tags and a legend with the area of each finish;
  - `draw_floor_finish_plan` also marks the details a site needs:
    - a stainless transition strip under each door where the finish or the level changes;
    - in wet rooms and outdoors, a floor drain (in the shower when there is one), the fall arrow "i=1%" and the drop (20 mm wet rooms, 50 mm outdoors);
    - how the tiles are set out (LÁT TỪ TÂM);
  - `draw_wall_finish_plan`: a band along the inside face of every wall in the pattern of its finish (one line for paint, two lines with the tile joints for tiles), broken at the doors and windows; the kitchen splashback behind the base cabinets; a code tag per room with the tiling height; the legend with the area of each wall finish;
  - `draw_ceiling_plan`: drop bands along the walls with the step line and LED cove, downlights in the band (or a grid), a ceiling lamp or a pendant over each dining table, level tags (level over code), light legend with counts. `mode=finish` gives the ceiling finish plan (materials, levels, the step widths dimensioned, ceiling legend with areas; no lights), `mode=lighting` the lighting layout (lights and their legend; no level tags);
  - every interior plan ends with its general notes (GHI CHÚ: units, site checks, material approval, and per plan: tile joints and falls, paint and tiling build-ups, board and access panels, set-out of the lights), or the notes you give;
  - `draw_interior_elevation`: each wall of a room seen from inside: cut walls, floor and ceiling (drop band), the doors and windows of the wall, the furniture and joinery backed on it (front view) and in the corners (side view) as blocks (one per type, size and view, `NT_MD_...` / `NT_MB_...`) with a wipeout under their outlines so that nearer items hide what is behind them, wall tile joints, kitchen backsplash, skirting, dimension chains and material notes with leaders;
  - `draw_joinery_detail`: kitchen run (base cabinets with doors/drawers/sink module, wall cabinet runs and hood, backsplash) or wardrobe: front at 1:10 with modules, hinge sides and handles, section 1-1 through the carcass with panel thicknesses and material notes; taken straight from a cabinet of the layout plan. `kind: "display"` draws the display casework of a showroom or gallery: bays between veneered fins, each with a recessed plinth, a base cabinet with push-open doors, a display shelf, a picture panel or a pegboard, a niche top shelf with an LED strip, a header box with the title of the bay, a top rail and a gypsum bulkhead; the elevation at 1:30 with material notes and dimension chains and section 1-1 at 1:10 beside it;
  - `lighting_calc`: illuminance check of the lights of the ceiling plan (TCVN 7114-1:2008 = ISO 8995-1): each light a point source with its beam (default photometry by kind, or lm, beam and W per code or per light), the direct light on a grid of the work plane of each room plus the inter-reflected light, then Em, Emin, Emax and U0 against the requirement of the room's task (found from its name: office 500 lx, meeting 500, reception 300, showroom 300, corridor 100...), the power and the lighting power density, and what to change where a room fails; vertical planes such as display walls; a CSV file and a table in the drawing. In a drawing reopened later it reads the lights of the ceiling plan kept in the drawing;
  - `material_schedule`: floors and ceilings in m², skirting in m (doors deducted), walls in m² face by face (openings and backsplash deducted by the rule set, reveals added; the same faces as the architectural bill), furniture, joinery, sanitary ware, equipment and lights by count, one row per code with its rooms; table and CSV.
  Finishes default by kind of room (dry rooms porcelain 600x600, paint, gypsum ceiling with a drop band; WC anti-slip tiles, wall tiles to the ceiling, moisture-resistant ceiling; yards no ceiling) and every result lists what was assumed.
- **Buildings of several floors** (`draw_plan` with `floors`): each floor has its own walls (or keeps those of the floor below), openings, stairs, balconies, rooms and roof; floor heights default to 3600 (ground floor) and 3300, slabs 120; parapets are copied from the walls below at their own height; a U stair shows UP on the ground floor, UP/DOWN in between and DOWN on the top floor; balconies get their slab edge and railing. The floor plans are drawn side by side, the elevations and sections stack every floor (levels of each floor and parapet, balcony railings, stairwell holes in the slabs, the stair cut along its flights), and the interior tools take `floor`.
- **Blocks, fields and multileaders, not bare lines**:
  - doors, windows and sliding doors are blocks, one per size (`MCP_CUA_DI_900`, `MCP_CUA_DI_2C_1400`, `MCP_CUA_SO_1200_220`), inserted rotated or mirrored, with code, type and width attributes;
  - furniture and sanitary ware are one block per kind and size (`NT_<code>_<type>_<width>x<depth>`, attributes code, name, size);
  - lights (`MCP_DEN_*`), code tags, ceiling tags, grid bubbles, level marks, section marks, the north arrow, interior elevation keys, bar marks and the title block are blocks too, their values attributes. `quantity_takeoff group_by=block` counts them with their values, and ATTEDIT or the properties palette edits them.

  Definitions are made the first time they are used. The AutoCAD API cannot author dynamic blocks, so each size is its own definition.
  Room labels show the area as a field of the room's `A-AREA` boundary: stretch the boundary, then REGEN or UPDATEFIELD.
  The material notes of interior elevations are multileaders whose content is a tag block (code boxed, a short description under it), in a row above the elevation (floor and skirting in a row under it), dashed and in the same order as what they name, so no two cross. Joinery details keep a column of text multileaders.
  Furniture and door tags are hexagons, material tags rectangles. Every drawing is titled with an underlined name and "TỶ LỆ: 1/50".
  The material schedule table shows each item's and light's block next to its code.
- **Professional layers** (`setup_layers`): an AIA/NCS-style architectural set with lineweights for monochrome plotting and descriptions in Vietnamese or English: `S-GRID` (CENTER), `S-COLS`, `A-WALL` (0.5 mm), `A-WALL-PATT`, `A-DOOR`, `A-GLAZ`, `A-OPEN`, `A-FLOR-STRS`, `A-FURN`, `A-FLOR-FIXT`, `A-AREA` (no plot), `A-ANNO-ROOM`, `A-ANNO-TEXT`, `A-ANNO-DIMS`, `A-ANNO-SYMB`, `A-ANNO-TTLB`, `A-ANNO-NOTE`, `A-ELEV`, `A-SECT`, `A-FLOR-CASE`, `A-CLNG`, `E-LITE`, `A-DETL`, `S-CONC`, `S-REBR`, `S-REBR-STIR`, `X-IMAGE` (no plot)...; `standard="mep"` adds the electrical and plumbing layers (`E-LITE-SWCH`, `E-POWR`, `E-POWR-WIRE`, `E-COMM`, `E-CABL-TRAY`, `E-COMM-TRAY`, `P-DOMW-CWTR`, `P-DOMW-HWTR`, `P-SANR-SOIL`, `P-SANR-WAST`, `P-STRM`, `P-EQPM`...). A layer scheme the drawing already has is followed instead (`draw_plan` takes a role-to-layer map).
- **Styles for a plot scale** (`setup_styles`): mm units, a TrueType text style (`MCP-ARIAL`, so Vietnamese never shows as `?`), a dimension style `MCP-1-<scale>` with architectural ticks and text above the line, a multileader style, table text and LTSCALE.
- **Working from a PDF drawing**: `import_pdf` draws a page of a PDF again at its real size, read from the file itself (not AutoCAD's PDFIMPORT): lines, circles and fills on the layers the PDF keeps, every dimension (a line with arrows, ticks or dots and its extension lines) as a DIMENSION in a dimension style made from the page, showing the value printed on it, and every text as TEXT: Vietnamese of the VNI and TCVN3 fonts in Unicode, Chinese in SimSun, text in fonts with no character map read from the font's glyphs. The scale comes from the printed dimensions (value over length), else from the scale the PDF records; a sheet with views at several scales is imported view by view (`region`, `scale`), and dimensions whose value is off their length are listed. Text the plot drew as strokes (SHX fonts) is found in blocks labelled #1, #2... on a layer that does not plot: Claude reads them on screenshots and `retype_pdf_text` replaces each block with TEXT at its place, height and length.
- **Working from images**: `view_image` shows an image file to Claude with a crop (zoom into a detail to read dimensions) and a pixel grid with coordinates; `attach_image` puts it in the drawing as a faded underlay on `X-IMAGE`, calibrated from two pixels of a known dimension and anchored on a drawing point; `draw_entities` can take points in image pixels (`image_handle`) to trace; `screenshot` renders the drawing off screen (white background, your view is not touched) so Claude compares its work with the source.
- **From a 3D model**: read the dimensions from the model (for example with SketchUp MCP) and redraw with `draw_plan`, or `import_drawing` a 2D DWG/DXF export (plan, section, elevation) with its layers prefixed, then clean it up and annotate it. Furniture of a SketchUp model: SketchUp MCP `plan_symbols` writes one plan symbol per kind of piece, and `insert_plan_symbols` makes each kind a block and inserts every piece at its place, turn and mirror, on A-FURN, A-FLOR-CASE, A-FLOR-FIXT or A-EQPM (cut lines on A-FURN-CUT): never traced as loose lines. Two places the model and the plan both have (`align`, e.g. two grid crossings) give the offset and the turn. When the model changes, `update: true` draws only the pieces that were added, removed, moved or exchanged, redefines the kinds whose shape changed, keeps what you moved, erased or copied by hand, and lists it all. `furniture_schedule` counts the blocks into a table with codes, symbols and sizes (CSV, Excel with unit prices), writes the codes on the plan, and checks the counts against another bill by code or name. The files of SketchUp MCP 1.10.0 hold more than furniture, and `insert_plan_symbols` draws it all:
  - the building: cut walls and columns with their hatch, doors, glass and stairs, each on its layer (left out where the drawing has walls already, unless you ask for them);
  - the ceiling plan (`plan_symbols` with `ceiling`): its outlines, lights and diffusers, and its heights as text (`+2700`, `+2400~+2700` for a slope), drawn beside the plan with the walls and a title;
  - the elevations (`elevation_symbols`): each a drawing of its own with floor line and title, not counted by the furniture schedule;
  - what was not drawn is always listed (`not_drawn`): hidden pieces, heights without room, parts this version does not know. `update: true` works for all of them.
- **Every entity type** (`draw_entities`): lines, polylines with arcs, rectangles, circles, arcs, ellipses, splines, points, text and multiline text, hatches (with islands), linear/aligned/angular/radius/diameter dimensions, dimension chains with an overall dimension, multileaders, blocks with attributes (also from a DWG file), tables. One batch is one Undo step; if one entity is wrong nothing is drawn and the error names it.
- **Editing** by handle: move, copy (repeated), rotate, scale, mirror, rectangular and polar arrays, offset (towards a point or both sides), explode (block attribute values are kept); properties, text and attribute values.
- **Quantities** (`quantity_takeoff`): per layer, block or type: counts, lengths (m), areas of closed outlines (m²), hatch areas (m²) and block counts with the tally of attribute values; CSV for Excel (`csv_format=semicolon` for Excel with Vietnamese/European regional settings: `;` separators, decimal commas).
- **Drawing QA** (`check_drawing`): stacked duplicates (they double quantities), polylines that look closed but are not, open outlines on area layers, Vietnamese text in SHX styles (shows `?`), missing fonts, unresolved xrefs and images, objects on Defpoints, typed-over dimension values, objects far from the rest, objects on layer 0, colors/linetypes/lineweights not ByLayer, layers outside the naming standard.
- **Fields**:
  - room areas are fields of the room boundaries;
  - in the finish schedule, floor and ceiling quantities are formula fields summing the room boundaries;
  - the bar schedule totals (bars, length, weight per row, per diameter, overall) are table formulas: change a count or a length in the table and the weights follow;
  - the title block's scale is a field of the viewport's scale, and its drawing number a field of the layout name.

  Decimal commas in Vietnamese.
- **Sheets** (`create_layout`, `export_pdf`): a layout on ISO A0-A4 with `DWG To PDF.pc3` and `monochrome.ctb`, a frame with ISO/TCVN margins, a title block and a locked viewport.
  - The title block on landscape A3-A0 is the vertical strip of Vietnamese construction sets: revisions, notes, client, project, item, consultant, chief of project, chief of division, designer, checker, drawing name, contract, version, phase, drawing number, scale and date, plus a general note along the bottom. `title_block.style=bottom` gives the 180 mm bottom block, which A4 and portrait sheets use. Either one is a block with attributes.
  - `views` puts several viewports on one sheet, each a model window at its own scale (a plan at 1:100 with a detail at 1:25, three floor plans side by side): packed in rows, bottoms aligned, centred in the drawing area; the title block scale then reads "NHƯ HÌNH" when the scales differ.
  - The viewport is at a standard scale fitted automatically, placed above or beside the title block, wherever the view fits (a warning if a given scale would crop it). `export_pdf` plots layouts into one multi-page PDF (layouts on different paper sizes give one PDF per size, e.g. `set_A3.pdf`, `set_A1.pdf`) or a model-space window at a scale.
- **Files** (`save_drawing`, `screenshot save_path`): DWG 2018/2013/2010/2007/2004/2000 and DXF; `copy=true` (the default for older versions and DXF) writes an export copy and leaves the open drawing as it is, otherwise Save As; PNG images of the drawing up to 4096 px.
- **`run_lisp`**: when no tool fits, Claude runs AutoLISP (results come back as JSON) as one Undo group. The code never touches the disk, so AutoCAD's SECURELOAD does not ask about it.
- **Every drawing edit is one Undo step** (`MCP_<TOOL>` in AutoCAD's Undo list). Changing the title blocks (`update_title_blocks`) is one step too: the drawing properties, the attributes of each sheet, the regen that shows them and the fit to the cells (with an earlier bridge, a few steps). A sheet or cover that gives new project data, and a drawing list that numbers the sheets (3/12), take one step more: the title blocks first, then what they draw.
- **AutoCAD commands**: `SRMCPSTATUS`, `SRMCPSTART`, `SRMCPSTOP`, `SRMCPPORT`, `SRMCPLOG`.

## How it works

```
Claude Desktop
    |  MCP over stdio
    v
srautocad-mcp-1.10.0.mcpb        Node.js MCP server, runs on the Node built into Claude Desktop
    |  one JSON request per command, TCP 127.0.0.1:9878 (localhost only)
    v
SRAutoCAD MCP Bridge               .NET add-in inside AutoCAD (autoloader bundle), runs commands on AutoCAD's main thread
    |  AutoCAD .NET API
    v
the open drawing
```

The bridge runs inside AutoCAD (not over COM from outside): every command runs on AutoCAD's main thread inside one document lock, which is fast on large drawings, safe, and gives one Undo step per command.

## Requirements

- **Claude Desktop** (a current version, with *Settings > Extensions*).
- **AutoCAD 2021, 2022, 2023 or 2024** (full AutoCAD or a vertical such as AutoCAD Architecture; **not AutoCAD LT**, which cannot load .NET add-ins) on **Windows 10/11**. Tested on AutoCAD 2024. AutoCAD 2025 and later run on .NET 8 and need a bridge built for it (not included yet).
- To build from source only: Node.js 18+, the Visual Studio Build Tools C# compiler and AutoCAD 2021-2024 installed.

## Install

1. **Install the extension in Claude Desktop**: download `srautocad-mcp-1.10.0.mcpb` and `SRAcadMcpBridge-1.10.0.bundle.zip` from the [latest release](https://github.com/2ez4gcx/srautocad-mcp/releases/latest), then in *Settings > Extensions* drag and drop the `.mcpb` into the window (or *Advanced settings > Install Extension...*), click *Install*. The build is not code-signed, so Claude Desktop may warn about it. Versions 1.2.1-1.3.0 were named *Construction AutoCAD MCP*: if that extension is installed, remove it in *Settings > Extensions* so the tools are not listed twice.
2. **Install the bridge in AutoCAD**: in a new chat ask Claude *"Install the SRAutoCAD MCP Bridge in AutoCAD"* (tool `install_autocad_bridge`). It copies `SRAcadMcpBridge.bundle` into `%APPDATA%\Autodesk\ApplicationPlugins`, which AutoCAD loads at startup. Manual install: unzip `SRAcadMcpBridge-1.10.0.bundle.zip` into that folder.
3. **Restart AutoCAD.** The add-in is not digitally signed: when AutoCAD asks about `SRAcadMcpBridge-1.10.0-<hash>.dll`, choose **Always Load**. Each new bridge build is a new file, so AutoCAD asks again after an update. (To never be asked, you can add the bundle folder to *Options > Files > Trusted Locations*, if your IT policy allows it.) Type `SRMCPSTATUS` in AutoCAD: it should say `SRAutoCAD MCP Bridge v1.10.0: RUNNING on 127.0.0.1:9878`. Then ask Claude *"Ping AutoCAD"*.

Options in *Settings > Extensions > AutoCAD MCP > Configure*: the bridge port (default 9878; if you change it, also type `SRMCPPORT` in AutoCAD) and the timeout per command (default 120 s).

To update: install the new `.mcpb`, ask Claude to install the bridge again, restart AutoCAD.

## A typical session: a plan from an image

> Here is a scan of a ground floor plan (D:/Project/scan.jpg). Draw it in AutoCAD at 1:100 with standard layers, full dimensions and room areas, then make an A3 sheet and a PDF.

Claude then: looks at the image (`view_image`, zooming into the dimensions), sets up layers and styles, attaches the scan as a calibrated underlay, draws the plan with `draw_plan`, adds furniture, fixtures and notes with `draw_entities`, compares with `screenshot`, fixes what differs, runs `check_drawing`, and creates the layout and the PDF.

Five sets of a townhouse 5x18 m with three floors and a stair tower, each its own drawing, as an office issues them:
- architecture [`examples/Nha-pho-5x18-KT.pdf`](examples/Nha-pho-5x18-KT.pdf): cover, drawing list, plans, roof plan, elevations, sections, stair detail, door and window schedule, finish quantities (also as [Excel](examples/Nha-pho-5x18-KT-khoi-luong-hoan-thien.xlsx));
- structure [`examples/Nha-pho-5x18-KC.pdf`](examples/Nha-pho-5x18-KC.pdf): cover, drawing list, general notes, foundation plan with the designed pad footings and a detail of each type, framing plans of the slabs of floors 2, 3, the stair tower and the roof, beam schedule, preliminary calculation (bearing pressure assumed 250 kPa), bar schedule and bill of quantities (also as [Excel](examples/Nha-pho-5x18-KC-bang-tinh.xlsx));
- interior [`examples/Nha-pho-5x18-NT.pdf`](examples/Nha-pho-5x18-NT.pdf): drawing list, furniture, floor, wall and ceiling finish plans, lighting, interior elevations, finish schedule;
- electrical [`examples/Nha-pho-5x18-DIEN.pdf`](examples/Nha-pho-5x18-DIEN.pdf): cover, drawing list, general notes and legend, lighting and power plans of every floor, single-line diagram with the board schedules, riser diagram and earthing detail, load calculation and bill of quantities (calculation also as [Excel](examples/Nha-pho-5x18-DIEN-bang-tinh.xlsx));
- plumbing [`examples/Nha-pho-5x18-CTN.pdf`](examples/Nha-pho-5x18-CTN.pdf): cover, drawing list, general notes and legend, water supply and drainage plans of every floor, riser diagrams, septic tank, manhole and WC details, calculation and bill of quantities (also as [Excel](examples/Nha-pho-5x18-CTN-bang-tinh.xlsx)).

Their DWGs sit next to them, and [`examples/Nha-pho-5x18-kiem-tra-khoi-luong.json`](examples/Nha-pho-5x18-kiem-tra-khoi-luong.json) is what `verify_quantities` returned for this house: the bills against AutoCAD's own measure.

A complete set from one photo (the photo itself is not included): [`examples/Nha-6x15-ho-so.pdf`](examples/Nha-6x15-ho-so.pdf) (6 A3 sheets: plan, four elevations, sections A-A and B-B at 1:100, beam, column, footing and bar schedule at 1:25), the interior set [`examples/Nha-6x15-noi-that.pdf`](examples/Nha-6x15-noi-that.pdf) (10 sheets: furniture layout, floor finish and ceiling plans at 1:50, interior elevations of the bedroom, kitchen and WC at 1:30, kitchen and wardrobe shop drawings at 1:10, finish schedule; CSV [`examples/Nha-6x15-vat-lieu.csv`](examples/Nha-6x15-vat-lieu.csv)), all in the drawing [`examples/Nha-6x15-ho-so.dwg`](examples/Nha-6x15-ho-so.dwg).

More prompts: [`mcpb/release-docs/SAMPLE_PROMPTS.md`](mcpb/release-docs/SAMPLE_PROMPTS.md).

## Other MCP clients

The server is a standard MCP server over stdio. Extract the `.mcpb` (it is a zip) and register `node <folder>/server/index.mjs`, for example in Claude Code:

```bat
claude mcp add srautocad --scope user -e AUTOCAD_MCP_TIMEOUT=120 -- node C:/Tools/srautocad-mcp/server/index.mjs
```

Environment variables: `AUTOCAD_MCP_PORT` (default 9878), `AUTOCAD_MCP_TIMEOUT` (seconds, default 120), `AUTOCAD_MCP_CONFIRM` (`0` / `false`: draw without stopping to confirm assumptions; in Claude Desktop the extension setting *Confirm assumptions before drawing*), `AUTOCAD_MCP_LIVE` (`0` / `false`: new drawings appear at once; in Claude Desktop the extension setting *Show new drawings stroke by stroke*).

## Troubleshooting

| Problem | Fix |
|---|---|
| `Cannot connect to AutoCAD` | Type `SRMCPSTATUS` in AutoCAD. Unknown command: install the bridge and restart AutoCAD (and allow the DLL). STOPPED: `SRMCPSTART`. Another program on port 9878: `SRMCPPORT`. |
| AutoCAD asked about `SRAcadMcpBridge-...dll` and the bridge does not start | You chose *Do Not Load*: AutoCAD remembers it for the session. Restart AutoCAD and choose *Always Load*. |
| Every PDF export takes about 30 s | AutoCAD itself plots slowly when the default Windows printer is a network printer that does not answer (AutoCAD's own PLOT command is just as slow). Choose a local default printer (e.g. *Microsoft Print to PDF*) or hide system printers in AutoCAD (*Options > Plot and Publish*). |
| `install_autocad_bridge` reports errors | Another AutoCAD may hold the files: close every AutoCAD and run it again. |

## Security

The bridge listens on 127.0.0.1 only, without authentication, like other local MCP bridges: any program running on your computer under your account can send it commands, including `run_lisp`. Use `SRMCPSTOP` in AutoCAD to stop it when you do not need it.

## Build from source

```bat
cd mcpb
npm ci
npm run build    :: compiles the bridge, bundles the server, packs dist/srautocad-mcp-<version>.mcpb
npm test         :: plan engine unit tests + server smoke test + the crew of SwarmRebuild
```

`ACAD_DIR` points the build to another AutoCAD 2021-2024 folder, `CSC` to another C# compiler.

## License

MIT, see [LICENSE](LICENSE).
