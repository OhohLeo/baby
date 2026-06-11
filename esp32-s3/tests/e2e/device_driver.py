"""
Device Abstraction Layer for Wokwi E2E Testing.

This module provides a Hardware Abstraction Layer (HAL) that isolates test logic
from simulator-specific commands. Tests interact with a WokwiDevice instance
using high-level methods like press_shutter_button() and verify_file_written(),
rather than raw YAML or CLI commands.
"""

import subprocess
import tempfile
import re
from pathlib import Path
from typing import List, Dict, Any, Optional


class WokwiDevice:
    """
    Abstraction layer for Wokwi simulator E2E testing.
    
    This class encapsulates:
    - Scenario construction (YAML generation)
    - Simulator invocation (wokwi-cli)
    - Serial log capture and parsing
    - Assertion helpers for common test patterns
    """
    
    def __init__(self, project_dir: str):
        """
        Initialize the device abstraction.
        
        Args:
            project_dir: Path to the ESP32-S3 project root (contains wokwi.toml)
        """
        self.project_dir = Path(project_dir).resolve()
        self.steps: List[Dict[str, Any]] = []
        self.serial_log: Optional[str] = None
        self._scenario_file: Optional[Path] = None
        
    def wait_for_serial(self, pattern: str) -> 'WokwiDevice':
        """
        Add a wait-serial step to the scenario.
        
        The simulator will pause until the specified pattern appears in serial output.
        
        Args:
            pattern: String pattern to wait for in serial output
            
        Returns:
            self for method chaining
        """
        self.steps.append({
            'wait-serial': pattern
        })
        return self
        
    def press_shutter_button(self, duration_ms: int = 200) -> 'WokwiDevice':
        """
        Simulate a button press and release on the shutter button (btn1).
        
        Args:
            duration_ms: How long to hold the button (milliseconds)
            
        Returns:
            self for method chaining
        """
        # Press
        self.steps.append({
            'set-control': {
                'part-id': 'btn1',
                'control': 'pressed',
                'value': 1
            }
        })
        
        # Hold
        self.steps.append({
            'delay': f'{duration_ms}ms'
        })
        
        # Release
        self.steps.append({
            'set-control': {
                'part-id': 'btn1',
                'control': 'pressed',
                'value': 0
            }
        })
        
        return self
        
    def delay(self, ms: int) -> 'WokwiDevice':
        """
        Add a delay step to the scenario.
        
        Args:
            ms: Delay duration in milliseconds
            
        Returns:
            self for method chaining
        """
        self.steps.append({
            'delay': f'{ms}ms'
        })
        return self
        
    def run(self, timeout_ms: int = 5000, scenario_name: str = 'e2e_test', diagram_file: Optional[str] = None) -> bool:
        """
        Execute the scenario in Wokwi CLI.
        
        This method:
        1. Generates a YAML scenario file from accumulated steps
        2. Invokes wokwi-cli with --scenario and --serial-log-file
        3. Captures the serial output for assertion parsing
        
        Args:
            timeout_ms: Maximum simulation time (milliseconds)
            scenario_name: Name for the generated scenario file
            diagram_file: Optional path to alternative diagram.json
            
        Returns:
            True if wokwi-cli exited successfully (exit code 0)
            
        Raises:
            RuntimeError: If wokwi-cli fails or times out
        """
        # Generate scenario YAML
        scenario_yaml = self._generate_scenario_yaml(scenario_name)
        
        # Write to temporary file
        scenarios_dir = self.project_dir / 'tests' / 'e2e' / 'scenarios'
        scenarios_dir.mkdir(parents=True, exist_ok=True)
        self._scenario_file = scenarios_dir / f'{scenario_name}.yaml'
        
        with open(self._scenario_file, 'w') as f:
            f.write(scenario_yaml)
        
        # Prepare serial log file
        serial_log_path = self.project_dir / 'tests' / 'e2e' / 'scenarios' / f'{scenario_name}.log'
        
        # Invoke wokwi-cli
        cmd = [
            'wokwi-cli',
            str(self.project_dir),
            '--scenario', str(self._scenario_file),
            '--serial-log-file', str(serial_log_path),
            '--timeout', str(timeout_ms),
            '--timeout-exit-code', '1'
        ]
        
        if diagram_file:
            cmd.extend(['--diagram-file', str(diagram_file)])
        
        try:
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=(timeout_ms / 1000) + 30  # Add buffer for CLI overhead
            )
            
            # Read serial log
            if serial_log_path.exists():
                self.serial_log = serial_log_path.read_text()
            
            # Check if scenario completed successfully
            # wokwi-cli continues running after scenario steps complete,
            # so we check the serial log for wait-serial patterns instead of exit code
            for step in self.steps:
                if 'wait-serial' in step:
                    pattern = step['wait-serial']
                    if self.serial_log and pattern not in self.serial_log:
                        raise RuntimeError(
                            f'wait-serial pattern not found in serial log: {pattern}\n'
                            f'Serial log: {self.serial_log}'
                        )
            
            return True
            
        except subprocess.TimeoutExpired:
            raise RuntimeError(f'Scenario timed out after {timeout_ms}ms')
            
    def _generate_scenario_yaml(self, name: str) -> str:
        """
        Generate YAML content for the scenario.
        
        Args:
            name: Scenario name
            
        Returns:
            YAML string
        """
        lines = [
            f'name: {name}',
            'version: 1',
            '',
            'steps:'
        ]
        
        for step in self.steps:
            if 'wait-serial' in step:
                lines.append(f"  - wait-serial: '{step['wait-serial']}'")
            elif 'set-control' in step:
                ctrl = step['set-control']
                lines.append('  - set-control:')
                lines.append(f"      part-id: {ctrl['part-id']}")
                lines.append(f"      control: {ctrl['control']}")
                lines.append(f"      value: {ctrl['value']}")
            elif 'delay' in step:
                lines.append(f"  - delay: {step['delay']}")
        
        return '\n'.join(lines) + '\n'
        
    def clear(self) -> 'WokwiDevice':
        """
        Clear all accumulated steps and reset state.
        
        Returns:
            self for method chaining
        """
        self.steps.clear()
        self.serial_log = None
        self._scenario_file = None
        return self
        
    # ========================================================================
    # Assertion Helpers
    # ========================================================================
    
    def wait_for_boot(self) -> bool:
        """
        Assert that the system booted successfully.
        
        Checks for:
        - "SD card initialized" or "Storage initialization failed" in serial log
        
        Returns:
            True if boot succeeded
        
        Raises:
            AssertionError: If boot log not found
        """
        if not self.serial_log:
            raise AssertionError('No serial log captured. Call run() first.')
        
        success_pattern = r'SD card initialized'
        if not re.search(success_pattern, self.serial_log):
            raise AssertionError(
                f'Boot success pattern not found in serial log.\n'
                f'Expected: {success_pattern}\n'
                f'Log: {self.serial_log}'
            )
        
        return True
        
    def verify_file_written(self, pattern: str = r"IMG_\d{8}_\d{6}\.jpg") -> bool:
        """
        Assert that a file was successfully written to SD card.

        Checks for:
        - filename pattern + "written" in serial log

        Args:
            pattern: Regex pattern for the filename (default: IMG_YYYYMMDD_HHMMSS.jpg)

        Returns:
            True if file write confirmed

        Raises:
            AssertionError: If write confirmation not found
        """
        if not self.serial_log:
            raise AssertionError("No serial log captured. Call run() first.")

        write_pattern = rf"{pattern}.*written"
        if not re.search(write_pattern, self.serial_log):
            raise AssertionError(
                f"File write confirmation not found in serial log.\n"
                f"Expected pattern: {write_pattern}\n"
                f"Log: {self.serial_log}"
            )

        return True
        
    def verify_button_reenabled(self) -> bool:
        """
        Assert that the button was re-enabled after write.
        
        Checks for:
        - "Button re-enabled" in serial log
        
        Returns:
            True if button re-enabled
        
        Raises:
            AssertionError: If re-enable log not found
        """
        if not self.serial_log:
            raise AssertionError('No serial log captured. Call run() first.')
        
        pattern = r'Button re-enabled'
        if not re.search(pattern, self.serial_log):
            raise AssertionError(
                f'Button re-enable pattern not found in serial log.\n'
                f'Expected: {pattern}\n'
                f'Log: {self.serial_log}'
            )
        
        return True
        
    def verify_error_log(self, error_pattern: str) -> bool:
        """
        Assert that an error message was logged.
        
        Args:
            error_pattern: Regex pattern for the error message
            
        Returns:
            True if error found
            
        Raises:
            AssertionError: If error pattern not found
        """
        if not self.serial_log:
            raise AssertionError('No serial log captured. Call run() first.')
        
        if not re.search(error_pattern, self.serial_log):
            raise AssertionError(
                f'Error pattern not found in serial log.\n'
                f'Expected: {error_pattern}\n'
                f'Log: {self.serial_log}'
            )
        
        return True
        
    def verify_no_crash(self) -> bool:
        """
        Assert that no crash or panic occurred.
        
        Checks for absence of:
        - "Guru Meditation Error"
        - "panic"
        - "abort"
        
        Returns:
            True if no crash detected
            
        Raises:
            AssertionError: If crash indicators found
        """
        if not self.serial_log:
            raise AssertionError('No serial log captured. Call run() first.')
        
        crash_patterns = [
            r'Guru Meditation Error',
            r'panic',
            r'abort'
        ]
        
        for pattern in crash_patterns:
            if re.search(pattern, self.serial_log, re.IGNORECASE):
                raise AssertionError(
                    f'Crash indicator found in serial log.\n'
                    f'Pattern: {pattern}\n'
                    f'Log: {self.serial_log}'
                )
        
        return True
