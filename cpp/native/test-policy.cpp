#include "picker.hpp"
#include "steering.hpp"

int main() {
    sift::Policy policy;
    policy.update({45, 50}, 8);
    if (policy.workers != 2 || policy.delay_ms != 0 || policy.ram_brake) return 1;
    policy.update({86, 50}, 8);
    if (policy.workers != 2) return 2;
    policy.update({86, 50}, 8);
    if (policy.workers != 1 || policy.delay_ms == 0) return 3;
    policy.automatic = false;
    policy.requested = 6;
    policy.update({75, 97}, 8);
    if (!policy.ram_brake || policy.workers != 1) return 4;
    policy.update({85, 89}, 8);
    policy.update({85, 89}, 8, false);
    if (!policy.ram_brake) return 5;
    policy.update({95, 92}, 8);
    policy.update({97, 89}, 8);
    if (!policy.ram_brake || !policy.cpu_brake || policy.workers != 1) return 6;
    policy.update({89, 89}, 8);
    if (policy.ram_brake || !policy.cpu_brake || policy.workers != 1) return 7;
    policy.update({89, 89}, 8);
    if (policy.cpu_brake || policy.workers != 2 || policy.delay_ms == 0) return 8;
    for (int tick = 0; tick < 5; ++tick) policy.update({75, 89}, 8);
    if (policy.workers != 6 || policy.delay_ms != 0) return 9;
    policy.update({}, 8);
    if (policy.workers != 1 || policy.delay_ms == 0) return 10;
}
