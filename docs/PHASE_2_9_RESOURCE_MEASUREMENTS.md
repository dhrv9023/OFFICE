# Phase 2.9: resource measurements (local Supabase on Docker Desktop)

Measured 2026-12-05 on the founder's machine: Windows 11 (build 26300), 15.2 GB RAM, 12 logical CPUs, WSL 2.6.3.0 (kernel 6.6.87.2), Ubuntu 24.04. Docker Desktop 4.101.0 (Engine 29.10.1), WSL2 backend, data root `E:\DockerDesktopData`. Supabase CLI 3.5.0, PostgreSQL 17.12. Sampling script: `measure.ps1` in the session scratchpad. Values are single samples at the timestamps in the raw log below. Nothing is estimated.

## Summary table

|                              Measurement | Before (Docker idle, no stack) |                                                                                          Supabase idle |                                    During tests | After stop |
| ---------------------------------------: | -----------------------------: | -----------------------------------------------------------------------------------------------------: | ----------------------------------------------: | ---------: |
|                         Windows free RAM |                       3,766 MB | 1,392–1,525 MB (page cache held by the WSL VM after the image pull); **4,274 MB** after one cache drop |                                  3,491–5,007 MB |   4,895 MB |
|  WSL available RAM (`free -m` in Ubuntu) |                       6,832 MB |                                                                6,520–6,532 MB (6,570 after cache drop) |                                  6,370–6,575 MB |   6,794 MB |
|          WSL VM working set (`VmmemWSL`) |                       2,766 MB |                                                         5,086–5,096 MB → **1,532 MB** after cache drop |                                  1,566–1,829 MB |   1,438 MB |
| Container memory (sum of `docker stats`) |                           0 MB |                                                                                             209–214 MB |                                          219 MB |       0 MB |
|                         Windows CPU load |                           17 % |                                                                                                 8–33 % | 9–100 % (100 % while vitest spawned 91 workers) |    31–35 % |
|                                  C: free |                       29.26 GB |                                                                                               29.23 GB |                                        29.20 GB |   29.20 GB |
|                                  E: free |                      142.45 GB |                                                                                              140.51 GB |                                       140.48 GB |  140.48 GB |
|                       Containers running |                              0 |                                                                                                      5 |                                               5 |          0 |
|      Docker disk images (`*.vhdx` on E:) |                       1,612 MB |                                                                                               3,596 MB |                                        3,628 MB |   3,628 MB |

Pre-install baseline (before Docker Desktop existed): Windows free 4.7 GB of 15.2 GB; WSL 7,039 MB available of 7,553 MB; C: 33.1 GB; E: 144.1 GB; CPU 12 %.

## Per-container memory (idle, then after the test burst)

| Container                                    |     Idle | After tests |
| -------------------------------------------- | -------: | ----------: |
| `supabase_db_OFFICE` (postgres 17.12.0.006)  | 88.6 MiB |    85.8 MiB |
| `supabase_kong_OFFICE` (kong 2.8.1)          | 99.8 MiB |   105.3 MiB |
| `supabase_auth_OFFICE` (gotrue v2.199.0)     | 11.0 MiB |    11.6 MiB |
| `supabase_inbucket_OFFICE` (mailpit v1.31.3) |  7.6 MiB |     9.1 MiB |
| `supabase_rest_OFFICE` (postgrest v16.6)     |  7.1 MiB |     7.6 MiB |

Disabled in `supabase/config.jsonc` (and confirmed stopped by `supabase status`): Studio (+ pg-meta), Realtime, Storage (+ imgproxy), Edge Runtime, Analytics (+ vector), pooler.

## Derived observations

- **Peak RAM:** WSL VM working set peaked at 5,096 MB, but that was page cache from the first image pull/extract, not the stack. A single `drop_caches` brought it to 1,532 MB. The real stack footprint is about 0.2 GB of containers plus about 1.0 GB of VM and Docker overhead. **Average during tests:** VM 1,620 MB, Windows free 4,722 MB (mean of 8 samples).
- **CPU spikes:** 100 % only while the unit suite spawned its workers (vitest, not Supabase). Containers stayed under 4 % CPU.
- **Disk:** C: lost 3.9 GB in total, all of it Docker Desktop's program files (3,976 MB in `C:\Program Files\Docker`). Images and volumes are on E: (`*.vhdx` grew 1,612 → 3,628 MB).
- **Startup:** first `supabase start` 149 s (including image download). Warm start 7.1 s. Stop 3.3 s and 3.2 s. The database volume is kept across stops.
- **Stability:** Postgres restart count 0, never OOM-killed, healthy throughout. 6,000 queries over 20 concurrent connections in 4.1 s with 0 errors. pgTAP smoke 2/2.
- **Tests without memory pressure:** yes, **after** page cache is released (lowest Windows free during tests: 3.5 GB). **Without** a cache release, Windows free sat at about 1.4 GB right after the first pull, which is pressure.

## WSL memory reclaim (`autoMemoryReclaim=dropCache`): applied, effect not detectable

**Founder-approved change, applied 2026-12-05.**

- `%USERPROFILE%\.wslconfig` did not exist before, so there was nothing to back up and no unrelated settings to preserve.
- Content now: `[experimental]` / `autoMemoryReclaim=dropCache`.
- No Docker data, images or volumes were deleted. After every restart the `supabase_db_OFFICE` volume and all 7 images were present.

**Method.** The same scenario was run each time: Supabase up; 2 GB written and read on a Docker named volume (Docker's always-mounted data disk, like image layers); memory sampled at 0, 30, 60 and 120 s while the file still existed; the volume was then removed. Metrics: Windows free RAM, the WSL VM's private (committed) memory, and in-VM `buff/cache`. The VM's working set alone proved misleading (Windows trims it without the VM freeing anything), and two earlier scenario versions were discarded:

- deleting the file freed the cache, which invalidated v1;
- each `wsl.exe -d Ubuntu` call let the idle Ubuntu instance shut down and drop its filesystem cache, which invalidated v2 and v3.

| Run (all with the stack up) | Docker state      | Setting | In-VM cache t0 → t30 → t60 → t120 (MB) | VM private memory t0 → t120 (MB) | Windows free t0 → t120 (MB) |
| --------------------------- | ----------------- | ------- | -------------------------------------- | -------------------------------- | --------------------------- |
| before-v4                   | running > 1 h     | off     | 2,720 → 2,763 → **492** → 492          | 3,748 → 1,558                    | 2,527 → 4,769               |
| after                       | freshly restarted | **on**  | 3,409 → 3,411 → 3,412 → **3,413**      | 4,395 → 4,397                    | 1,195 → 1,192               |
| reverted (control)          | freshly restarted | off     | 3,427 → 3,428 → 3,430 → **3,430**      | 4,637 → 4,658                    | 671 → 674                   |

**Result.**

- With the setting **on** and **off**, a freshly restarted Docker kept the 2 GB of cache for at least 120 s.
- The only quick release (within 60 s) happened on a long-running Docker instance with the setting off. The setting itself therefore showed **no detectable improvement**, and the release behaviour depends on how long Docker has been running, not on the setting.
- An initial reading after the first run ("the setting makes it worse") was wrong. The control run disproved it, and the approved setting was restored.
- Windows free memory fell as low as **441 MB** during the control run (host CPU 20–65 % from other activity), so memory pressure remains possible during heavy Docker I/O.

**Stability.**

- One restart **hung**: the Docker engine stopped answering and Docker Desktop exited about 7 minutes later. That restart used a forced sequence (closing the window, `--quit`, then force-killing processes before `wsl --shutdown`).
- The three later restarts were clean: the first launched Docker Desktop after it had already exited (plus `wsl --shutdown`), and the other two used `docker desktop stop` / `docker desktop start`. Two had the setting on, one had it off. All were stable: Docker probes 3/3 or 4/4, the Ubuntu integration worked, and Supabase started and stopped.
- The hang is therefore attributed **with moderate confidence** to the forced restart, not the setting. **Restart Docker only with `docker desktop stop` / `docker desktop start`.**

**Recommendation.** Keep the setting (harmless as observed; approved). If memory pressure matters, cap the VM with `memory=6GB` under `[wsl2]` (not applied; needs approval) and restart Docker Desktop before long sessions.

## Raw samples

```
before-docker-idle            | winFreeMB=3,766 | wslAvailMB=6832 | vmmemWSL_MB=2,766 | containersMemMB=0   | cpu%=17  | C_GB=29.26 | E_GB=142.45 | containers=0 | vhdxMB=1,612 | 11:18:04
supabase-idle-1               | winFreeMB=1,392 | wslAvailMB=6532 | vmmemWSL_MB=5,086 | containersMemMB=211 | cpu%=8   | C_GB=29.23 | E_GB=140.51 | containers=5 | vhdxMB=3,596 | 11:21:52
supabase-idle-2               | winFreeMB=1,410 | wslAvailMB=6525 | vmmemWSL_MB=5,086 | containersMemMB=214 | cpu%=9   | C_GB=29.23 | E_GB=140.51 | containers=5 | vhdxMB=3,596 | 11:22:16
supabase-idle-3               | winFreeMB=1,525 | wslAvailMB=6520 | vmmemWSL_MB=5,096 | containersMemMB=214 | cpu%=24  | C_GB=29.23 | E_GB=140.51 | containers=5 | vhdxMB=3,596 | 11:22:40
supabase-idle-after-dropcache | winFreeMB=4,274 | wslAvailMB=6570 | vmmemWSL_MB=1,532 | containersMemMB=209 | cpu%=33  | C_GB=29.22 | E_GB=140.51 | containers=5 | vhdxMB=3,596 | 11:23:47
during-tests-1                | winFreeMB=4,771 | wslAvailMB=6370 | vmmemWSL_MB=1,829 | containersMemMB=219 | cpu%=100 | C_GB=29.21 | E_GB=140.51 | containers=5 | vhdxMB=3,628 | 11:26:15
during-tests-2                | winFreeMB=3,491 | wslAvailMB=6575 | vmmemWSL_MB=1,701 | containersMemMB=219 | cpu%=100 | C_GB=29.21 | E_GB=140.48 | containers=5 | vhdxMB=3,628 | 11:26:24
during-tests-3                | winFreeMB=4,856 | wslAvailMB=6569 | vmmemWSL_MB=1,574 | containersMemMB=219 | cpu%=34  | C_GB=29.21 | E_GB=140.48 | containers=5 | vhdxMB=3,628 | 11:26:33
during-tests-4                | winFreeMB=4,869 | wslAvailMB=6565 | vmmemWSL_MB=1,575 | containersMemMB=219 | cpu%=13  | C_GB=29.21 | E_GB=140.48 | containers=5 | vhdxMB=3,628 | 11:26:41
during-tests-5                | winFreeMB=4,927 | wslAvailMB=6561 | vmmemWSL_MB=1,575 | containersMemMB=219 | cpu%=13  | C_GB=29.21 | E_GB=140.48 | containers=5 | vhdxMB=3,628 | 11:26:49
during-tests-6                | winFreeMB=5,007 | wslAvailMB=6563 | vmmemWSL_MB=1,571 | containersMemMB=219 | cpu%=36  | C_GB=29.21 | E_GB=140.48 | containers=5 | vhdxMB=3,628 | 11:26:57
during-tests-7                | winFreeMB=4,925 | wslAvailMB=6561 | vmmemWSL_MB=1,566 | containersMemMB=219 | cpu%=9   | C_GB=29.2  | E_GB=140.48 | containers=5 | vhdxMB=3,628 | 11:27:05
during-tests-8                | winFreeMB=4,934 | wslAvailMB=6562 | vmmemWSL_MB=1,566 | containersMemMB=219 | cpu%=15  | C_GB=29.2  | E_GB=140.48 | containers=5 | vhdxMB=3,628 | 11:27:13
after-stop                    | winFreeMB=4,895 | wslAvailMB=6794 | vmmemWSL_MB=1,438 | containersMemMB=0   | cpu%=35  | C_GB=29.2  | E_GB=140.48 | containers=0 | vhdxMB=3,628 | 11:27:49
after-stop-2                  | winFreeMB=4,893 | wslAvailMB=6786 | vmmemWSL_MB=1,521 | containersMemMB=0   | cpu%=31  | C_GB=29.2  | E_GB=140.48 | containers=0 | vhdxMB=3,628 | 11:28:11
```

"During tests" workload: the full unit suite (1,120 passed / 6 skipped, 18 s) concurrently with a database burst (20 connections × 300 queries over JSONB temp tables, all rolled back) and a pgTAP smoke test (rolled back).
