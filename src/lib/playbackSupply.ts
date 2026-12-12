type Refill = { seconds: number; added: number };

// Measure completed refill cycles so a partial segment doesn't skew the estimate.
export class PlaybackSupply {
    private refills: Refill[] = [];
    private last: { at: number; end: number } | null = null;
    private penalty = 0;
    private inStall = false;
    private stableSeconds = 0;
    p95 = 0;
    capacity: number | null = null;
    meanGap = 0;
    overdue = false;

    // Compare the reserve at the start of a normal gap, not its expected trough.
    elapsedGap(now: number) {
        if (!this.last || this.capacity === null || this.overdue) return 0;
        return Math.min(this.p95, (now - this.last.at) / 1000);
    }

    reset() {
        this.refills = [];
        this.last = null;
        this.p95 = this.meanGap = this.penalty = this.stableSeconds = 0;
        this.capacity = null;
        this.overdue = this.inStall = false;
    }

    interrupt() {
        this.last = null;
        this.overdue = false;
    }

    recordStall() {
        if (!this.inStall) this.penalty = Math.min(4, this.penalty + 1);
        this.inStall = true;
        this.stableSeconds = 0;
        this.interrupt();
    }

    observe(now: number, end: number, runway: number, dt: number, rate = 1) {
        if (runway >= 3) {
            this.inStall = false;
            this.stableSeconds += dt;
            if (this.stableSeconds >= 60) {
                this.penalty = Math.max(0, this.penalty - 0.5);
                this.stableSeconds = 0;
            }
        }
        const last = this.last;
        if (!last || end < last.end - 0.5) {
            this.last = { at: now, end };
            this.overdue = false;
            return;
        }
        const seconds = (now - last.at) / 1000;
        const added = end - last.end;
        const expected = this.p95 || this.refills[this.refills.length - 1]?.seconds || 0;
        this.overdue = seconds >= Math.max(2, expected + 0.5);
        if (added < 0.05) return;

        this.last = { at: now, end };
        this.overdue = false;
        // A player with a full queue may deliberately stop requesting segments.
        if (seconds <= 0 || seconds > 15 || (seconds > 2 && runway - added / rate > 10)) return;
        const cycles = this.refills;
        cycles.push({ seconds, added });
        if (cycles.length > 120) cycles.shift();
        let duration = 0;
        let total = 0;
        for (let i = cycles.length - 1; i >= 0; i--) {
            duration += cycles[i].seconds;
            total += cycles[i].added;
            if (duration >= 12 && cycles.length - i >= 4) break;
        }
        if (cycles.length < 4 || duration < 5) return;
        const gaps = cycles.map(c => c.seconds).sort((a, b) => a - b);
        this.p95 = gaps[Math.ceil(gaps.length * 0.95) - 1];
        this.meanGap = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
        this.capacity = total / duration;
    }

    safeBuffer(rate: number, fallback: number) {
        if (this.capacity === null) return Math.max(fallback, 4 * rate) + rate * this.penalty;
        // Only count losses remaining AFTER each refill. The gap itself is covered by P95.
        let loss = 0;
        let worst = 0;
        let duration = 0;
        for (let i = this.refills.length - 1; i >= 0 && duration < 12; i--) {
            const cycle = this.refills[i];
            duration += cycle.seconds;
            loss += rate * cycle.seconds - cycle.added;
            worst = Math.max(worst, loss);
        }
        const reaction = Math.max(3 + this.meanGap, this.p95 + 1);
        const reserve = rate * (reaction + this.penalty) + worst;
        return Math.min(rate * 12, reserve);
    }
}
