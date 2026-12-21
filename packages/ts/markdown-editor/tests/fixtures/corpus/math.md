# Pricing and the math behind it

The basic plan costs $5 and the pro plan costs $10 per month. Neither of
those dollar signs is math.

The discount is computed from the ratio $r = \frac{p_1}{p_2}$, which for
our prices gives $r = 0.5$.

## Derivation

The full annual cost follows from the geometric series:

$$
C = \sum_{n=0}^{11} p \cdot (1 - d)^n = p \cdot \frac{1 - (1 - d)^{12}}{d}
$$

where $p$ is the monthly price and $d$ the monthly discount rate.

A second display block, with alignment:

$$
\begin{aligned}
E &= mc^2 \\
F &= ma
\end{aligned}
$$

Remember: a lone price like $7 stays plain text, while $x + y$ is inline
math. Both appear in real notes.

## Edge cases

A single-line display block $$x + y$$ can even sit mid-sentence, and one
alone on its line:

$$x^2 + y^2 = z^2$$

Adjacent spans $a$ $b$ stay separate.

An empty pair $$$$ is not math.

Nor is a whitespace-only pair $$   $$ math.

A space after the opener means $ not math $ stays plain, and an opener whose
first closer candidate is space-preceded fails outright: $x $ y$ has no math.
