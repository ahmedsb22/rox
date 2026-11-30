import os
from glob import glob

from setuptools import find_packages, setup

package_name = "drone_gateway"

setup(
    name=package_name,
    version="1.0.0",
    packages=find_packages(exclude=["test"]),
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package_name]),
        ("share/" + package_name, ["package.xml"]),
        (os.path.join("share", package_name, "launch"), glob("launch/*.launch.py")),
        (os.path.join("share", package_name, "config"), glob("config/*.yaml")),
    ],
    install_requires=["setuptools"],
    zip_safe=True,
    maintainer="Kestrel Ops",
    maintainer_email="ops@example.com",
    description="PX4 uXRCE-DDS telemetry and Offboard mission gateway for Kestrel GCS.",
    license="MIT",
    tests_require=["pytest"],
    entry_points={"console_scripts": ["gateway = drone_gateway.node:main"]},
)
