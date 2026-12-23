// Preload for a test: the server sees a quiet machine. The page counts a high load average as an alert, and a CI runner often has one.
require('os').loadavg = () => [1, 1, 1];
