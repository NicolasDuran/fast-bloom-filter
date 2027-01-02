# Bloom Filter Bench — Comparative Report
  
  **Date:** 2026-12-31T12:34:51.904Z
  **Runtime:** Node v24.16.0 (darwin/arm64)
  
  **Adapters:** FastBloomFilter, bloomfilter, bloom-filters, bloom-filter, @ably/bloomit  
  **Scenarios:** 4
  
  *Tables rank adapters within the same fixed bit-count/hash-count scenario. Primary values use **adaptive throughput units** (Ops/Kops/Mops/Gops). Sub-labels show percentage relative to the best in that metric (higher is better for throughput; lower is better for FP rate). Timings are medians of 5 runs with GC before/after each run. Buffer scenarios include only adapters with native Buffer support.*
  
  ### strings N=1e5, M=2^21 (~256KiB), K=10
  
  - **N:** 100,000  •  **Bits:** 2,097,152  •  **K:** 10  •  **Data:** strings
  
  | Adapter | Add Throughput | Has-hit Throughput | Has-miss Throughput | FP Rate |
  |:--|--:|--:|--:|--:|
  | FastBloomFilter | **19.26 Mops** <br><sub>100.0% of best</sub> | **20.75 Mops** <br><sub>100.0% of best</sub> | **19.99 Mops** <br><sub>100.0% of best</sub> | 0.00500% <br><sub>80.0% of best</sub> |
| bloomfilter | 11.05 Mops <br><sub>57.4% of best</sub> | 11.36 Mops <br><sub>54.7% of best</sub> | 10.77 Mops <br><sub>53.9% of best</sub> | 0.00600% <br><sub>66.7% of best</sub> |
| @ably/bloomit | 1.598 Mops <br><sub>8.3% of best</sub> | 1.638 Mops <br><sub>7.9% of best</sub> | 2.529 Mops <br><sub>12.7% of best</sub> | 0.00700% <br><sub>57.1% of best</sub> |
| bloom-filter | 1.431 Mops <br><sub>7.4% of best</sub> | 1.353 Mops <br><sub>6.5% of best</sub> | 5.252 Mops <br><sub>26.3% of best</sub> | 0.0120% <br><sub>33.3% of best</sub> |
| bloom-filters | 166.6 Kops <br><sub>0.9% of best</sub> | 172.6 Kops <br><sub>0.8% of best</sub> | 162.3 Kops <br><sub>0.8% of best</sub> | **0.00400%** <br><sub>100.0% of best</sub> |
  

  ### strings N=1e6, M=2^24 (~2MiB), K=10
  
  - **N:** 1,000,000  •  **Bits:** 16,777,216  •  **K:** 10  •  **Data:** strings
  
  | Adapter | Add Throughput | Has-hit Throughput | Has-miss Throughput | FP Rate |
  |:--|--:|--:|--:|--:|
  | FastBloomFilter | **18.83 Mops** <br><sub>100.0% of best</sub> | **18.73 Mops** <br><sub>100.0% of best</sub> | **16.43 Mops** <br><sub>100.0% of best</sub> | **0.0318%** <br><sub>100.0% of best</sub> |
| bloomfilter | 10.78 Mops <br><sub>57.3% of best</sub> | 9.347 Mops <br><sub>49.9% of best</sub> | 9.805 Mops <br><sub>59.7% of best</sub> | 0.0352% <br><sub>90.3% of best</sub> |
| @ably/bloomit | 1.556 Mops <br><sub>8.3% of best</sub> | 1.594 Mops <br><sub>8.5% of best</sub> | 2.368 Mops <br><sub>14.4% of best</sub> | 0.0350% <br><sub>90.9% of best</sub> |
| bloom-filters | 152.2 Kops <br><sub>0.8% of best</sub> | 151.8 Kops <br><sub>0.8% of best</sub> | 157.9 Kops <br><sub>1.0% of best</sub> | 0.0319% <br><sub>99.7% of best</sub> |
  

  ### buf128k N=500, M=2^13 (~1KiB), K=12
  
  - **N:** 500  •  **Bits:** 8,192  •  **K:** 12  •  **Data:** buffer128k
  
  | Adapter | Add Throughput | Has-hit Throughput | Has-miss Throughput | FP Rate |
  |:--|--:|--:|--:|--:|
  | FastBloomFilter | **345.6 Kops** <br><sub>100.0% of best</sub> | **343.9 Kops** <br><sub>100.0% of best</sub> | **339.2 Kops** <br><sub>100.0% of best</sub> | **0.00%** <br><sub>–</sub> |
| @ably/bloomit | 152.7 Kops <br><sub>44.2% of best</sub> | 153.5 Kops <br><sub>44.6% of best</sub> | 158.5 Kops <br><sub>46.7% of best</sub> | **0.00%** <br><sub>–</sub> |
| bloom-filter | 799.2 ops <br><sub>0.2% of best</sub> | 813.2 ops <br><sub>0.2% of best</sub> | 4.611 Kops <br><sub>1.4% of best</sub> | **0.00%** <br><sub>–</sub> |
| bloom-filters | 171.3 ops <br><sub>0.0% of best</sub> | 171.5 ops <br><sub>0.0% of best</sub> | 171.2 ops <br><sub>0.1% of best</sub> | **0.00%** <br><sub>–</sub> |
  

  ### buf2m   N=20, M=2^18 (~32KiB), K=12
  
  - **N:** 20  •  **Bits:** 262,144  •  **K:** 12  •  **Data:** buffer2m
  
  | Adapter | Add Throughput | Has-hit Throughput | Has-miss Throughput | FP Rate |
  |:--|--:|--:|--:|--:|
  | FastBloomFilter | **22.27 Kops** <br><sub>100.0% of best</sub> | **21.78 Kops** <br><sub>100.0% of best</sub> | **21.55 Kops** <br><sub>100.0% of best</sub> | **0.00%** <br><sub>–</sub> |
| @ably/bloomit | 6.698 Kops <br><sub>30.1% of best</sub> | 7.324 Kops <br><sub>33.6% of best</sub> | 6.946 Kops <br><sub>32.2% of best</sub> | **0.00%** <br><sub>–</sub> |
| bloom-filter | 40.73 ops <br><sub>0.2% of best</sub> | 39.11 ops <br><sub>0.2% of best</sub> | 508.3 ops <br><sub>2.4% of best</sub> | **0.00%** <br><sub>–</sub> |
| bloom-filters | 9.390 ops <br><sub>0.0% of best</sub> | 9.025 ops <br><sub>0.0% of best</sub> | 8.653 ops <br><sub>0.0% of best</sub> | **0.00%** <br><sub>–</sub> |
  