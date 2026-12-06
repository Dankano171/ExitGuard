# Risk factor availability and verdicts

The numeric thresholds and factor weights are configured in [policy.json](../config/policy.json). `minimumAvailableFactors` is the minimum number of the three structural factors that must have sufficient, comparable history before ExitGuard can issue a structural verdict. Its default is `2`.

Each factor is evaluated independently:

- **Holders** is unavailable when its holder-chart history, comparison anchors, or trend calculation is insufficient.
- **Concentration** is unavailable when the required snapshots or history are missing, or the same ten eligible holders cannot be compared across the window.
- **Liquidity** is unavailable when sufficient history for the pinned pool is missing or its reserve change cannot be computed.

An unavailable factor is excluded from breach counting and scoring; it cannot force `INSUFFICIENT_DATA` by itself. With fewer available factors than the policy minimum, the verdict is `INSUFFICIENT_DATA`. Otherwise, two or more available breached factors produce `EXIT`, exactly one produces `WATCH`, and none produces `SAFE`. Price is informational and never contributes to availability, scoring, or verdicts.

The configured breach thresholds are unchanged by this availability rule. The report retains individual coverage and reasons so consumers can show which factors were used and why other factors were unavailable.
