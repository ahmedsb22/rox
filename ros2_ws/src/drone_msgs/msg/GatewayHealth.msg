# Health of the Kestrel ROS 2 gateway, published at 1 Hz.
uint64 timestamp          # [us] Gateway clock
bool connected            # PX4 telemetry is flowing
uint8 clients             # Connected dashboard clients
float32 telemetry_hz      # Measured telemetry publication rate
bool offboard             # Offboard stream currently engaged
bool mission_active       # A dashboard mission is executing
string mode               # PX4 navigation state name
bool armed                # PX4 arming state
