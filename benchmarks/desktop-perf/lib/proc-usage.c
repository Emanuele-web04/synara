#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
  mach_timebase_info_data_t timebase;
  mach_timebase_info(&timebase);
  printf("[");
  int printed = 0;
  for (int index = 1; index < argc; index += 1) {
    int pid = atoi(argv[index]);
    struct rusage_info_v4 usage;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&usage) != 0) continue;
    double cpuMs = (double)(usage.ri_user_time + usage.ri_system_time) * timebase.numer / timebase.denom / 1e6;
    printf("%s{\"pid\":%d,\"footprint\":%llu,\"peak\":%llu,\"cpuMs\":%.4f,\"interruptWakeups\":%llu}",
           printed ? "," : "", pid, usage.ri_phys_footprint, usage.ri_lifetime_max_phys_footprint, cpuMs,
           usage.ri_interrupt_wkups);
    printed = 1;
  }
  printf("]\n");
  return 0;
}
