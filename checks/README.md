# The reviewer's checks

These are the `reviewer` seat's own files from the submitted run: the scripts it wrote to
check each stage against the specification, and the logs and results they produced. The
seat kept them in a scratch folder outside the result repository, as its mandate asks
("its checks live outside the stage folders"). The operator copied them here after the
run so that a reader can see how each verdict was reached. Nothing here was edited.

| Folder | What it holds |
|---|---|
| `reviewer/stage1/` … `stage4/` | The seat's scripts for that stage (a model of the specification written from the spec alone, random-request runs against it, races, kills, bursts, quarters against the supplied simulator, browser walks of the interface) and the logs of their runs. `out-<revision>/` holds the results for that revision. |
| `reviewer/h<stage>-<revision>-host/`, `…-isolated/` | Output of the event harness as the reviewer ran it on that revision. |

Left out to keep the repository small, and for no other reason: the seat's copies of the
service source at each revision (`src-*`, `quick-*`, `cut-*`, `old*`), its clone of the
result repository, 291 screenshots of the interface, caches, and the folders the harness
writes for its own bookkeeping. The scripts expect the paths of the machine they ran on
and the supplied simulator next to them; they are here as evidence, not as a test suite
to run as is.

The other seats' scratch folders (measurements by the builder and the optimizer, the
designer's notes) are not included.
