# Ragged tables

Tests rows with missing or extra cells, with and without edge pipes, and empty cells.

## Missing and extra cells

| A | B | C |
| --- | --- | --- |
| one | two | three |
| only one |
| two | cells |
| four | cells | here | extra |

## No leading or trailing pipes

A | B | C
--- | --- | ---
1 | 2 | 3
4 | 5 | 6

## Mixed edges

| A | B | C
| --- | --- | ---
| 1 | 2 | 3 |
4 | 5 | 6 |

## Empty cells

| A | B | C |
| --- | --- | --- |
|  | filled |  |
| filled |  | filled |
|  |  |  |

The end.
