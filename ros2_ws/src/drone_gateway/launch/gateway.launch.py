"""Start the uXRCE-DDS agent (optional) and the Kestrel gateway."""

from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument, ExecuteProcess
from launch.conditions import IfCondition
from launch.substitutions import LaunchConfiguration, PathJoinSubstitution
from launch_ros.actions import Node
from launch_ros.substitutions import FindPackageShare


def generate_launch_description() -> LaunchDescription:
    params = PathJoinSubstitution(
        [FindPackageShare("drone_gateway"), "config", "gateway.yaml"]
    )
    start_agent = LaunchConfiguration("start_agent")
    agent_port = LaunchConfiguration("agent_port")

    agent = ExecuteProcess(
        cmd=["MicroXRCEAgent", "udp4", "-p", agent_port],
        output="screen",
        condition=IfCondition(start_agent),
    )

    gateway = Node(
        package="drone_gateway",
        executable="gateway",
        name="kestrel_gateway",
        output="screen",
        parameters=[params],
    )

    return LaunchDescription(
        [
            DeclareLaunchArgument(
                "start_agent",
                default_value="true",
                description="Start MicroXRCEAgent in this launch (set false to run it elsewhere).",
            ),
            DeclareLaunchArgument(
                "agent_port",
                default_value="8888",
                description="UDP port shared with PX4's uxrce_dds_client.",
            ),
            agent,
            gateway,
        ]
    )
