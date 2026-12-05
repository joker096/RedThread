package com.vow.app.ui.screens.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.Chip
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes

@Composable
fun OnboardingValuesScreen(
    onNext: () -> Unit
) {
    val allValues = listOf(
        "Honesty", "Family", "Loyalty", "Ambition", "Kindness", "Adventure",
        "Stability", "Growth", "Faith", "Humor", "Independence", "Compassion",
        "Respect", "Communication", "Trust", "Creativity", "Health", "Learning"
    )

    var selectedValues by remember { mutableStateOf<MutableSet<String>>(mutableSetOf()) }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Top,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = "Step 7 of 8",
            fontSize = 14.sp,
            color = VowColors.OnSurfaceVariant
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "What values matter most?",
            fontSize = 28.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
            color = VowColors.OnBackground,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Select at least 3 (max 8)",
            fontSize = 16.sp,
            color = VowColors.OnSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(24.dp))

        LazyColumn(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(allValues.chunked(3)) { row ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    row.forEach { value ->
                        val isSelected = value in selectedValues
                        Chip(
                            onClick = {
                                if (isSelected) {
                                    selectedValues.remove(value)
                                } else if (selectedValues.size < 8) {
                                    selectedValues.add(value)
                                }
                            },
                            modifier = Modifier.weight(1f),
                            colors = androidx.compose.material3.ChipDefaults.chipColors(
                                containerColor = if (isSelected) VowColors.Secondary else VowColors.Surface,
                                contentColor = if (isSelected) VowColors.OnSecondary else VowColors.OnSurface
                            ),
                            shape = VowShapes.pill
                        ) {
                            Text(
                                text = value,
                                fontSize = 14.sp,
                                fontWeight = if (isSelected) androidx.compose.ui.text.font.FontWeight.Medium else androidx.compose.ui.text.font.FontWeight.Normal
                            )
                        }
                    }
                }
            }
        }

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.weight(1f))

        Button(
            onClick = { if (selectedValues.size >= 3) onNext() },
            modifier = Modifier.fillMaxWidth(),
            enabled = selectedValues.size >= 3,
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.Primary,
                disabledContainerColor = VowColors.OnSurfaceMuted.copy(alpha = 0.3f)
            )
        ) {
            Text("Continue", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnPrimary)
        }
    }
}