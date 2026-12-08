/** Minute-bin activity, not CPU utilization or a universal high/low threshold.
 * Unknown intervals break a run; they never become recorded zeroes. */
export function ioFrequency(minutes: ReadonlyArray<{at:number;actual:number|null}>) {
    let peak=0,active=0,longest=0,run=0,previous=-Infinity;
    for (const minute of minutes) {
        if (minute.actual !== null) peak=Math.max(peak,minute.actual);
        if (minute.actual !== null && minute.actual>0) {
            active++;
            run=minute.at-previous===60000 ? run+1 : 1;
            longest=Math.max(longest,run);
        } else run=0;
        previous=minute.at;
    }
    return {peak,active,longest};
}
