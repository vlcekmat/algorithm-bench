# Algorithm Bench

A scratchpad for wrapping your head around algorithms while you code. Drag data around, draw on it, and step through algorithms one frame at a time with live pseudocode and state.

- **Array**: bubble, insertion, selection, quick and merge sort, binary search, two pointers. Drag bars to change values or reorder them.
- **Graph**: click to add nodes, Shift-drag or use Connect to add edges, double-click to edit labels and weights. BFS, DFS, Dijkstra, Prim, topological sort. Paste an edge list to import.
- **Grid**: paint walls and mud, drag start/end, generate mazes, paste text maps (`#` wall, `~` mud, `S`, `E`). BFS, DFS, Dijkstra, A*, greedy best-first.
- **Your code**: write `run(data, step)` in JavaScript; every `step(msg, pointers, vars)` call becomes a frame, with the current line highlighted.
- **Sketch**: a paper-style whiteboard. Pen, eraser, boxes, circles, arrows and text, plus arrays, stacks, queues, tables, linked lists, trees, hash tables, variables and pointers you edit by hand. Double-click or just type to change a cell, drag a value onto another cell to swap, drag from a list node's right slot to point it somewhere, and move pointers with the arrow keys. Arrows stay attached when you move things. **Capture step** saves the board so you can replay a hand simulation with the player. Undo, export PNG.
- **Operations next to the structure** (in Sketch): select a structure and a bar appears right beside it with everything it supports: push / pop / peek on a stack, enqueue / dequeue on a queue, append / prepend / insert / delete / reverse on an array, insert after / append at end / delete & relink on a list node, left / right child and delete subtree on a tree node, add to bucket on a hash table, rows and columns on a table, +1 / −1 on a variable, plus highlight, duplicate and delete. Stack and queue pointers (`top`, `front`, `back`) follow along. **Two-finger click** (right-click) on empty board inserts a structure right there; on a structure it lists all its operations. Everything works with just a trackpad.
- **Operation keys** (in Sketch): hold ⌥ Option (Alt) and press A add / push / enqueue, R remove / pop / dequeue, K peek, B prepend, I insert after (⇧I before), D delete, V reverse, C clear, E edit, F / M field / method, the arrow keys for rows and columns, tree children and +1 / −1, and 1–5 for highlights. The right-click menu and the bar's tooltips show each key. **I** opens the insert menu at the cursor and **Shift+F10** (or the menu key) opens the operations menu for the selection; both are navigated with the arrow keys and Enter.
- **Example or empty** (in Sketch): the switch on the Insert panel (and in the right-click menu) decides whether new structures come with example values or start empty.
- **UML** (in Sketch): classes and interfaces with attribute/operation compartments, notes, actors, use cases and sequence-diagram lifelines. Arrows can be associations, inheritance, realization, dependency, aggregation, composition or return messages, with a label and multiplicities. Insert *Class example* or *Sequence example* to start from a diagram. Select or hover a class and click **+** to add a field or method; type `name: Type`, press Enter to add the next one; double-click a line to edit it. Arrows between classes default to association.
- **Sequence diagram from code** (in Sketch): pick a Java or Kotlin project folder, name a start and an end method (`OrdersController.finalizeOrder`, `OrderServiceImpl.java:send`, `OrderArchiveService.callGet(int,String)`), and the call path between them is drawn on the board as lifelines, messages, activation bars and `alt` fragments, all ordinary Sketch items you can move and edit. The code is parsed with tree-sitter (no compiler needed) and resolved with types: imports, fields, constructor injection, locals, overloads by argument type, inherited methods, generics. A call through an interface or an overridable method is never guessed: every implementation in the project becomes an `alt` branch ("possible implementation"), narrowed only when type arguments prove a branch impossible (a `SurveyController extends AbstractCrudController<Survey, ...>` only reaches `SurveyService`). Interfaces with no implementation in the code (Spring Data repositories, generated clients) get a note instead. Add an optional **trace** (OpenTelemetry/OTLP, Jaeger or Zipkin JSON, or a plain `[{id, parentId, name}]` list) of one request and the calls it saw turn green and say *confirmed*; the rest stay grey as *possible (unconfirmed)*. **Copy** / **Save file** give the same diagram as PlantUML or Mermaid text (pick the format next to them). Sample traces are in `seqmap/examples/`.
- **Fragments, self-calls and activation bars** (in Sketch): *Fragment (alt)* inserts a combined fragment (alt, opt, loop, par, break, critical, group) with editable guards and else branches. An arrow from a lifeline back to itself is drawn as a self-call loop. Generated diagrams put activation bars on lifelines; a lifeline's panel can remove them.
- **Quick add** (in Sketch): select or hover an array, stack, table or list node and click **+** to append a cell, push, add a row/column or add the next node. Enter keeps adding; Esc stops.
- **Arrows** (in Sketch): hover a shape and drag one of its blue dots to connect it to something. Drag an arrow to move it as a whole without changing its direction; ends dropped on a shape stay pinned to that spot.
- **Guide** (`guide.html`): algorithms with their costs; data structures and when to use each; a problem-solving process, signals-to-pattern table and code templates; design principles and all 22 classic design patterns (linked to Refactoring Guru) plus architecture patterns; popular technologies with "pick it when / pick something else when" for each; an interactive **technology picker** that asks a few questions and recommends a stack; and rules for working with AI without losing code quality. *Try it* and *Draw it* links open the matching view in the bench.
- **Todo** (6): several todo lists. Enter adds the next task, Backspace on an empty one removes it, drag the handle or press Alt + ↑/↓ to reorder, tick tasks off, hide or clear finished ones. New lists are named after today's date unless you type a name. Give a list a category to group it with others (click a category to fold it). The selected list also sits in a collapsible card at the top of the side panel in every other workspace.
- **Backup** (header): export everything (all workspaces, sketches, todo lists and theme) or just the todo lists as JSON, or the todo lists as a readable Markdown checklist. **Import from file** adds the lists from a todo export, or restores a full backup after asking first. In Chrome/Edge you pick where the file is saved; elsewhere it goes to Downloads.
- **Theme**: the button next to Guide switches between auto (follows your system), dark and light; the choice is remembered on both pages.
- **Annotate** (P) draws notes over any view. Space plays, arrow keys step.

Works offline and installs as an app (Chrome/Edge: install icon in the address bar; iPhone: Share → Add to Home Screen; Android: menu → Install app).

No build step: it is plain HTML, CSS and JS. The version shown next to the title lives in `version.js`: bump `APP_VERSION` (and `APP_DATE`) there after changing any file. The offline cache is named after it, so installed copies pick up the update.

## Run it locally

`./algbench.sh` serves this folder on `http://localhost:8765/` and opens it in a Chrome app window (or your default browser). `./algbench.sh stop` stops the server, `./algbench.sh status` shows whether it is running. Set `ALGBENCH_PORT` to use another port.

## seqmap from a terminal

The analysis behind *Sequence diagram from code* also runs as a command (Node 18+), printing PlantUML or, with `--format mermaid` (or `--out x.mmd`), Mermaid:

```
./seqmap.sh --repo ~/code/shop --start OrdersController.finalizeOrder --end RabbitMqServiceImpl.send
./seqmap.sh --repo ~/code/shop --start ... --end ... --trace trace.json --out diagram.puml
./seqmap.sh --repo ~/code/shop --start ... --end ... --format mermaid
./seqmap.sh --repo ~/code/shop --list Order      # find method names
./seqmap.sh --help
```

Code layout (`seqmap/`): `lang/java.js` and `lang/kotlin.js` turn syntax trees into file models; `resolve.js` builds the call graph with JVM semantics (shared by both languages); `core.js` finds the paths and builds the diagram model, PlantUML and Mermaid; `trace.js` matches spans to methods. A new language means a new file in `lang/` (and its grammar in `vendor/`); path search and drawing stay as they are. Parsers: tree-sitter (`vendor/`, MIT).
