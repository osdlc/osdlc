# Table alignment

Tests the four column alignments: left, center, right, and none.

| Left | Center | Right | None |
| :--- | :---: | ---: | --- |
| a | b | c | d |
| longer left text | mid | 1,024 | plain |
| x | y | 7 | z |

Alignment follows the delimiter row. A colon on the left means left, on both sides means center, on the right means right.

| Item | Qty | Price |
| :-- | :-: | --: |
| Apples | 3 | 1.50 |
| Pears | 12 | 12.25 |
| Plums | 100 | 0.99 |

Only the first and last columns here carry an alignment:

| Name | Notes | Total |
| :--- | --- | ---: |
| One | first | 10 |
| Two | second | 200 |
